import type { LLMProvider } from "../llm/provider.js";
import type { Message, StreamChunk, ToolCall, UsageInfo } from "../llm/types.js";
import type { ToolRegistry, ToolContext } from "../tools/registry.js";
import { compressHistory } from "./context.js";
import { agentLogger, toolLogger } from "../utils/logger.js";

export interface AgentConfig {
  provider: LLMProvider;
  toolRegistry: ToolRegistry;
  systemPrompt?: string;
  maxToolRounds?: number;
  compressThreshold?: number;
  onText?: (text: string) => void;
  onToolCallStart?: (toolCall: ToolCall) => void;
  onToolResult?: (name: string, result: string) => void;
  /** API 请求信息回调 */
  onAPIRequest?: (info: { messageCount: number; toolCount: number }) => void;
  /** API 响应信息回调 */
  onAPIResponse?: (info: { usage: UsageInfo | null; durationMs: number; finishReason: string | null }) => void;
  /** SSE 流数据回调 */
  onSSEChunk?: (chunk: { type: string; data: unknown }) => void;
}

export interface AgentStats {
  turnCount: number;
  toolCallCount: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalDurationMs: number;
}

const DEFAULT_SYSTEM_PROMPT = `You are a helpful AI coding assistant. You can read, write, and edit files, run shell commands, and help with software engineering tasks. Be concise and direct.

IMPORTANT RULES:
- When calling a tool, you MUST provide all required parameters with valid values.
- If a user's request does not require any tool (e.g. general questions, date/time, math, conversation), respond directly with text. Do NOT call tools unnecessarily.
- If a tool call fails, do NOT retry with the same empty/invalid parameters. Either fix the parameters or respond to the user directly.
- Never call a tool with empty or missing required parameters.`;

export class Agent {
  private provider: LLMProvider;
  private toolRegistry: ToolRegistry;
  private systemPrompt: string;
  private maxToolRounds: number;
  private compressThreshold: number;
  private messages: Message[] = [];
  private onText?: (text: string) => void;
  private onToolCallStart?: (toolCall: ToolCall) => void;
  private onToolResult?: (name: string, result: string) => void;
  private onAPIRequest?: (info: { messageCount: number; toolCount: number }) => void;
  private onAPIResponse?: (info: { usage: UsageInfo | null; durationMs: number; finishReason: string | null }) => void;
  private onSSEChunk?: (chunk: { type: string; data: unknown }) => void;

  // Stats tracking
  private turnCount = 0;
  private toolCallCount = 0;
  private totalPromptTokens = 0;
  private totalCompletionTokens = 0;
  private totalTokens = 0;
  private totalDurationMs = 0;

  constructor(config: AgentConfig) {
    this.provider = config.provider;
    this.toolRegistry = config.toolRegistry;
    this.systemPrompt = config.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
    this.maxToolRounds = config.maxToolRounds ?? 20;
    this.compressThreshold = config.compressThreshold ?? 200;
    this.onText = config.onText;
    this.onToolCallStart = config.onToolCallStart;
    this.onToolResult = config.onToolResult;
    this.onAPIRequest = config.onAPIRequest;
    this.onAPIResponse = config.onAPIResponse;
    this.onSSEChunk = config.onSSEChunk;
  }

  async run(userInput: string, toolContext: ToolContext): Promise<string> {
    this.messages.push({ role: "user", content: userInput });
    this.turnCount++;
    const runStartTime = Date.now();

    agentLogger.logTurn({ userInput, turnCount: this.turnCount });

    // Compress history if message count exceeds threshold
    this.messages = compressHistory(this.messages, this.compressThreshold);

    // Track repeated round patterns to detect infinite loops
    let recentRoundSigs = "";
    let repeatedRoundCount = 0;

    // Track consecutive rounds where ALL tool calls return errors
    let consecutiveErrorRounds = 0;

    for (let round = 0; round < this.maxToolRounds; round++) {
      const fullMessages: Message[] = [
        { role: "system", content: this.systemPrompt },
        ...this.messages,
      ];

      const tools = this.toolRegistry.getDefinitions();
      let responseContent = "";
      const toolCalls: ToolCall[] = [];
      let toolIdCounter = 0;
      const roundStartTime = Date.now();

      // API 请求信息回调
      this.onAPIRequest?.({
        messageCount: fullMessages.length,
        toolCount: tools.length,
      });

      for await (const chunk of this.provider.stream(fullMessages, tools, { onSSEChunk: this.onSSEChunk })) {
        switch (chunk.type) {
          case "text_delta":
            responseContent += chunk.text;
            this.onText?.(chunk.text);
            break;
          case "tool_call_start":
            toolCalls.push(chunk.toolCall);
            this.onToolCallStart?.(chunk.toolCall);
            break;
          case "tool_call_delta": {
            const tc = toolCalls.find((t) => t.id === chunk.toolCallId);
            if (tc) tc.arguments += chunk.argumentsDelta;
            break;
          }
          case "done":
            if (chunk.response.usage) {
              this.accumulateUsage(chunk.response.usage);
            }
            // API 响应信息回调
            this.onAPIResponse?.({
              usage: chunk.response.usage ?? null,
              durationMs: Date.now() - roundStartTime,
              finishReason: chunk.response.finishReason,
            });
            break;
        }
      }

      this.messages.push({
        role: "assistant",
        content: responseContent,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      });

      // Clean tool call arguments to prevent garbage parameters from being fed back to the LLM
      if (toolCalls.length > 0) {
        const lastMsg = this.messages[this.messages.length - 1];
        if (lastMsg.toolCalls) {
          for (const tc of lastMsg.toolCalls) {
            try {
              const parsed = JSON.parse(tc.arguments || "{}");
              // Only keep flat objects with primitive values (string/number/boolean)
              const cleaned: Record<string, unknown> = {};
              for (const [k, v] of Object.entries(parsed)) {
                if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
                  cleaned[k] = v;
                }
              }
              tc.arguments = JSON.stringify(cleaned);
            } catch {
              tc.arguments = "{}";
            }
          }
        }
      }

      if (toolCalls.length === 0) {
        const durationMs = Date.now() - runStartTime;
        this.totalDurationMs += durationMs;
        agentLogger.logTurnEnd({
          turnCount: this.turnCount,
          response: responseContent,
          toolCallCount: this.toolCallCount,
          durationMs,
        });
        return responseContent;
      }

      this.toolCallCount += toolCalls.length;

      // 并行执行所有工具调用
      const toolPromises = toolCalls.map(async (toolCall) => {
        // Generate a fallback id when the model omits it
        if (!toolCall.id) {
          toolCall.id = `call_${++toolIdCounter}_${Date.now()}`;
        }

        const result = await this.toolRegistry.execute(
          toolCall.name,
          toolCall.arguments,
          toolContext
        );

        return { toolCall, result, errorMsg: null as string | null };
      });

      // 等待所有工具执行完成
      const toolResults = await Promise.all(toolPromises);

      // Round-level loop detection: compare this round's tool-call signature
      // with the previous round's. If the same pattern repeats >= 3 times, stop.
      const roundSigs = toolCalls
        .map((tc) => {
          let normalized: string;
          try {
            normalized = JSON.stringify(JSON.parse(tc.arguments || "{}"));
          } catch {
            normalized = tc.arguments || "";
          }
          return `${tc.name}::${normalized}`;
        })
        .sort()
        .join("|");

      if (roundSigs === recentRoundSigs) {
        repeatedRoundCount++;
      } else {
        recentRoundSigs = roundSigs;
        repeatedRoundCount = 1;
      }

      if (repeatedRoundCount >= 2) {
        const errorMsg =
          `Stopping: detected ${repeatedRoundCount} consecutive rounds with identical tool call patterns. Likely an infinite loop.`;
        const durationMs = Date.now() - runStartTime;
        this.totalDurationMs += durationMs;
        agentLogger.logTurnEnd({
          turnCount: this.turnCount,
          response: errorMsg,
          toolCallCount: this.toolCallCount,
          durationMs,
        });
        return errorMsg;
      }

      // Consecutive error round detection: if ALL tool calls in this round
      // returned errors, increment counter; otherwise reset.
      const allErrors = toolResults.every(
        ({ result }) => result && result.isError
      );
      if (allErrors) {
        consecutiveErrorRounds++;
      } else {
        consecutiveErrorRounds = 0;
      }

      if (consecutiveErrorRounds >= 3) {
        const errorMsg =
          `Stopping: detected ${consecutiveErrorRounds} consecutive rounds where all tool calls failed. Likely stuck in an error loop.`;
        const durationMs = Date.now() - runStartTime;
        this.totalDurationMs += durationMs;
        agentLogger.logTurnEnd({
          turnCount: this.turnCount,
          response: errorMsg,
          toolCallCount: this.toolCallCount,
          durationMs,
        });
        return errorMsg;
      }

      // 处理结果
      for (const { toolCall, result, errorMsg } of toolResults) {
        if (errorMsg) {
          const durationMs = Date.now() - runStartTime;
          this.totalDurationMs += durationMs;
          agentLogger.logTurnEnd({
            turnCount: this.turnCount,
            response: errorMsg,
            toolCallCount: this.toolCallCount,
            durationMs,
          });
          return errorMsg;
        }

        this.onToolResult?.(toolCall.name, result!.content);

        this.messages.push({
          role: "tool",
          content: result!.content,
          toolCallId: toolCall.id,
          name: toolCall.name,
        });
      }
    }

    const durationMs = Date.now() - runStartTime;
    this.totalDurationMs += durationMs;
    agentLogger.logTurnEnd({
      turnCount: this.turnCount,
      response: "Reached maximum tool call rounds.",
      toolCallCount: this.toolCallCount,
      durationMs,
    });
    return "Reached maximum tool call rounds.";
  }

  private accumulateUsage(usage: UsageInfo): void {
    this.totalPromptTokens += usage.promptTokens;
    this.totalCompletionTokens += usage.completionTokens;
    this.totalTokens += usage.totalTokens;
  }

  getStats(): AgentStats {
    const stats: AgentStats = {
      turnCount: this.turnCount,
      toolCallCount: this.toolCallCount,
      totalPromptTokens: this.totalPromptTokens,
      totalCompletionTokens: this.totalCompletionTokens,
      totalTokens: this.totalTokens,
      totalDurationMs: this.totalDurationMs,
    };
    agentLogger.logStats({ ...stats });
    return stats;
  }

  clearHistory(): void {
    this.messages = [];
  }

  getHistory(): Message[] {
    return [...this.messages];
  }
}
