import type { LLMProvider } from "../llm/provider.js";
import type { Message, ToolCall } from "../llm/types.js";
import type { ToolRegistry, ToolContext } from "../tools/registry.js";
import type { AgentStats } from "../agent/loop.js";
import { Agent } from "../agent/loop.js";
import { EventEmitter, createAsyncIterable } from "./events.js";
import type { AgentEvent } from "./events.js";

/**
 * Session 配置
 */
export interface SessionConfig {
  provider: LLMProvider;
  toolRegistry: ToolRegistry;
  systemPrompt: string;
  maxToolRounds?: number;
  compressThreshold?: number;
}

/**
 * Session 事件回调
 */
export interface SessionEvents {
  onText?: (text: string) => void;
  onToolCallStart?: (toolCall: ToolCall) => void;
  onToolResult?: (name: string, result: string, isError: boolean) => void;
  onConfirm?: (message: string) => Promise<boolean>;
  /** API 请求信息回调 */
  onAPIRequest?: (info: { messageCount: number; toolCount: number }) => void;
  /** API 响应信息回调 */
  onAPIResponse?: (info: { usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null; durationMs: number; finishReason: string | null }) => void;
  /** SSE 流数据回调 */
  onSSEChunk?: (chunk: { type: string; data: unknown }) => void;
}

/**
 * Session 类 - 封装 Agent 生命周期
 *
 * 所有 UI 层（CLI、Web、VS Code）都通过 Session API 与 Agent 交互
 */
export class Session {
  private agent: Agent;
  private events: SessionEvents;
  private eventEmitter: EventEmitter<AgentEvent>;
  private cwd: string;

  constructor(
    config: SessionConfig,
    events: SessionEvents = {},
    cwd: string = process.cwd()
  ) {
    this.events = events;
    this.cwd = cwd;
    this.eventEmitter = new EventEmitter<AgentEvent>();

    this.agent = new Agent({
      provider: config.provider,
      toolRegistry: config.toolRegistry,
      systemPrompt: config.systemPrompt,
      maxToolRounds: config.maxToolRounds,
      compressThreshold: config.compressThreshold,
      onText: (text) => {
        this.eventEmitter.emit({ type: "text_delta", text });
        events.onText?.(text);
      },
      onToolCallStart: (toolCall) => {
        this.eventEmitter.emit({ type: "tool_call_start", toolCall });
        events.onToolCallStart?.(toolCall);
      },
      onToolResult: (name, result) => {
        this.eventEmitter.emit({ type: "tool_result", name, result, isError: false });
        events.onToolResult?.(name, result, false);
      },
      onAPIRequest: events.onAPIRequest,
      onAPIResponse: events.onAPIResponse,
      onSSEChunk: events.onSSEChunk,
    });
  }

  /**
   * 发送消息并获取响应
   */
  async send(input: string): Promise<string> {
    this.eventEmitter.emit({ type: "turn_start", turnCount: this.agent.getStats().turnCount + 1 });

    try {
      const toolContext: ToolContext = {
        cwd: this.cwd,
        confirm: this.events.onConfirm ?? (async () => true),
        permissionMode: "confirm",
      };

      const response = await this.agent.run(input, toolContext);

      this.eventEmitter.emit({ type: "turn_end", stats: this.agent.getStats() });
      this.eventEmitter.emit({ type: "done" });

      return response;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.eventEmitter.emit({ type: "error", message });
      throw err;
    }
  }

  /**
   * 获取事件流（AsyncIterable）
   */
  getEventStream(): AsyncIterable<AgentEvent> {
    return createAsyncIterable(this.eventEmitter);
  }

  /**
   * 获取事件发射器（用于自定义订阅）
   */
  getEventEmitter(): EventEmitter<AgentEvent> {
    return this.eventEmitter;
  }

  /**
   * 获取对话历史
   */
  getHistory(): Message[] {
    return this.agent.getHistory();
  }

  /**
   * 获取统计信息
   */
  getStats(): AgentStats {
    return this.agent.getStats();
  }

  /**
   * 清空对话历史
   */
  clearHistory(): void {
    this.agent.clearHistory();
  }

  /**
   * 获取内部 Agent 实例（供需要直接操作 Agent 的场景使用）
   */
  getAgent(): Agent {
    return this.agent;
  }
}
