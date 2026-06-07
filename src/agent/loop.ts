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
}

export interface AgentStats {
  turnCount: number;
  toolCallCount: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalDurationMs: number;
}

const DEFAULT_SYSTEM_PROMPT = `You are a helpful AI coding assistant. You can read, write, and edit files, run shell commands, and help with software engineering tasks. Be concise and direct.`;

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
  }

  async run(userInput: string, toolContext: ToolContext): Promise<string> {
    this.messages.push({ role: "user", content: userInput });
    this.turnCount++;
    const runStartTime = Date.now();

    agentLogger.logTurn({ userInput, turnCount: this.turnCount });

    // Compress history if message count exceeds threshold
    this.messages = compressHistory(this.messages, this.compressThreshold);

    // Track consecutive identical tool calls to detect infinite loops
    let lastToolCallSig = "";
    let consecutiveCount = 0;
    const MAX_CONSECUTIVE_SAME_CALL = 3;

    for (let round = 0; round < this.maxToolRounds; round++) {
      const fullMessages: Message[] = [
        { role: "system", content: this.systemPrompt },
        ...this.messages,
      ];

      const tools = this.toolRegistry.getDefinitions();
      let responseContent = "";
      const toolCalls: ToolCall[] = [];
      let toolIdCounter = 0;

      for await (const chunk of this.provider.stream(fullMessages, tools)) {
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
            break;
        }
      }

      this.messages.push({
        role: "assistant",
        content: responseContent,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      });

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

        // Detect infinite loop: same tool + same args repeated N times
        // Normalize arguments to catch variations like {} vs "" vs {"command":""}
        let normalizedArgs: string;
        try {
          normalizedArgs = JSON.stringify(JSON.parse(toolCall.arguments || "{}"));
        } catch {
          normalizedArgs = toolCall.arguments || "";
        }
        const sig = `${toolCall.name}::${normalizedArgs}`;
        if (sig === lastToolCallSig) {
          consecutiveCount++;
        } else {
          lastToolCallSig = sig;
          consecutiveCount = 1;
        }
        if (consecutiveCount >= MAX_CONSECUTIVE_SAME_CALL) {
          return {
            toolCall,
            result: null as null,
            errorMsg: `Stopping: detected ${consecutiveCount} consecutive identical calls to "${toolCall.name}" with the same arguments. Likely an infinite loop.`,
          };
        }

        const result = await this.toolRegistry.execute(
          toolCall.name,
          toolCall.arguments,
          toolContext
        );

        return { toolCall, result, errorMsg: null };
      });

      // 等待所有工具执行完成
      const toolResults = await Promise.all(toolPromises);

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
