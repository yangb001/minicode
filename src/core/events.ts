import type { ToolCall } from "../llm/types.js";
import type { AgentStats } from "../agent/loop.js";

/**
 * Agent 生命周期事件
 */
export type AgentEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_call_start"; toolCall: ToolCall }
  | { type: "tool_result"; name: string; result: string; isError: boolean }
  | { type: "turn_start"; turnCount: number }
  | { type: "turn_end"; stats: AgentStats }
  | { type: "error"; message: string }
  | { type: "done" };

/**
 * 泛型事件发射器
 */
export class EventEmitter<T> {
  private handlers: Set<(event: T) => void> = new Set();

  /**
   * 订阅事件
   * @returns 取消订阅函数
   */
  on(handler: (event: T) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /**
   * 发射事件
   */
  emit(event: T): void {
    for (const handler of this.handlers) {
      handler(event);
    }
  }

  /**
   * 获取订阅者数量
   */
  get size(): number {
    return this.handlers.size;
  }

  /**
   * 清除所有订阅
   */
  clear(): void {
    this.handlers.clear();
  }
}

/**
 * 将 EventEmitter 包装为 AsyncIterable
 */
export function createAsyncIterable<T>(
  emitter: EventEmitter<T>,
  predicate?: (event: T) => boolean
): AsyncIterable<T> {
  const queue: T[] = [];
  let resolve: ((value: IteratorResult<T>) => void) | null = null;
  let done = false;

  const unsubscribe = emitter.on((event) => {
    if (predicate && !predicate(event)) return;

    if (resolve) {
      resolve({ value: event, done: false });
      resolve = null;
    } else {
      queue.push(event);
    }
  });

  return {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<T>> {
          if (queue.length > 0) {
            return Promise.resolve({ value: queue.shift()!, done: false });
          }

          if (done) {
            return Promise.resolve({ value: undefined as any, done: true });
          }

          return new Promise((r) => {
            resolve = r;
          });
        },

        return(): Promise<IteratorResult<T>> {
          done = true;
          unsubscribe();
          return Promise.resolve({ value: undefined as any, done: true });
        },
      };
    },
  };
}
