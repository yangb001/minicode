import type {
  LLMOptions,
  LLMResponse,
  Message,
  StreamChunk,
  ToolCall,
  ToolDefinition,
  UsageInfo,
} from "./types.js";
import type { LLMProvider } from "./provider.js";
import { apiLogger } from "../utils/logger.js";

export interface OpenAIProviderConfig {
  apiKey: string;
  baseUrl?: string;
  defaultModel?: string;
}

function sanitizeJson(s: string): string {
  if (!s || !s.trim()) return "{}";
  try {
    JSON.parse(s);
    return s;
  } catch {
    return "{}";
  }
}

export class OpenAIProvider implements LLMProvider {
  readonly name = "openai";
  private apiKey: string;
  private baseUrl: string;
  private defaultModel: string;

  constructor(config: OpenAIProviderConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = config.baseUrl ?? "https://api.openai.com/v1";
    this.defaultModel = config.defaultModel ?? "gpt-4o";
  }

  getDefaultModel(): string {
    return this.defaultModel;
  }

  setDefaultModel(model: string): void {
    this.defaultModel = model;
  }

  async chat(
    messages: Message[],
    tools?: ToolDefinition[],
    options?: LLMOptions
  ): Promise<LLMResponse> {
    const body = this.buildBody(messages, tools, options, false);
    apiLogger.logRequest({
      model: body.model as string,
      messages: body.messages as unknown[],
      tools: body.tools as unknown[] | undefined,
      stream: false,
    });
    const startTime = Date.now();
    try {
      const res = await this.fetch("/chat/completions", body);
      const data = await res.json();
      const response = this.parseResponse(data);
      apiLogger.logResponse({
        model: body.model as string,
        content: response.content,
        toolCalls: response.toolCalls,
        finishReason: response.finishReason,
        usage: response.usage,
        durationMs: Date.now() - startTime,
      });
      return response;
    } catch (err) {
      apiLogger.logError({
        message: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  async *stream(
    messages: Message[],
    tools?: ToolDefinition[],
    options?: LLMOptions
  ): AsyncIterable<StreamChunk> {
    const maxRetries = 3;
    const body = this.buildBody(messages, tools, options, true);
    apiLogger.logRequest({
      model: body.model as string,
      messages: body.messages as unknown[],
      tools: body.tools as unknown[] | undefined,
      stream: true,
    });
    const startTime = Date.now();
    const toolCalls: Map<number, ToolCall> = new Map();
    let fullContent = "";
    let usage: UsageInfo | undefined;
    let lastError: Error | undefined;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      if (attempt > 0) {
        const delay = Math.min(1000 * 2 ** (attempt - 1), 10_000);
        await new Promise((r) => setTimeout(r, delay));
        // Reset accumulated state for retry — the consumer will receive
        // chunks from the beginning again.
        toolCalls.clear();
        fullContent = "";
        usage = undefined;
      }

      try {
        const res = await this.fetch("/chat/completions", body);
        const reader = res.body?.getReader();
        if (!reader) throw new Error("No response body");

        const decoder = new TextDecoder();
        let buffer = "";

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed || !trimmed.startsWith("data: ")) continue;
              const data = trimmed.slice(6);
              if (data === "[DONE]") continue;

              try {
                const chunk = JSON.parse(data);

                // SSE 流数据回调
                options?.onSSEChunk?.({ type: "sse", data: chunk });

                // Parse usage info first — may arrive in a chunk with empty choices
                if (chunk.usage) {
                  usage = {
                    promptTokens: chunk.usage.prompt_tokens ?? 0,
                    completionTokens: chunk.usage.completion_tokens ?? 0,
                    totalTokens: chunk.usage.total_tokens ?? 0,
                  };
                }

                const delta = chunk.choices?.[0]?.delta;
                if (!delta) continue;

                if (delta.content) {
                  fullContent += delta.content;
                  yield { type: "text_delta", text: delta.content };
                }

                if (delta.tool_calls) {
                  for (const tc of delta.tool_calls) {
                    const idx = tc.index;
                    if (!toolCalls.has(idx)) {
                      const newCall: ToolCall = {
                        id: tc.id ?? "",
                        name: tc.function?.name ?? "",
                        arguments: "",
                      };
                      toolCalls.set(idx, newCall);
                      yield { type: "tool_call_start", toolCall: newCall };
                    }

                    const existing = toolCalls.get(idx)!;

                    // Always update id/name when present, even if this chunk
                    // carries no argument data — fixes interleaved start/delta.
                    if (tc.id) existing.id = tc.id;
                    if (tc.function?.name) existing.name = tc.function.name;

                    if (tc.function?.arguments) {
                      existing.arguments += tc.function.arguments;
                      yield {
                        type: "tool_call_delta",
                        toolCallId: existing.id,
                        argumentsDelta: tc.function.arguments,
                      };
                    }
                  }
                }
              } catch {
                // skip malformed chunks
              }
            }
          }
        } finally {
          reader.releaseLock();
        }

        // Stream completed successfully
        apiLogger.logResponse({
          model: body.model as string,
          content: fullContent,
          toolCalls: Array.from(toolCalls.values()),
          finishReason: toolCalls.size > 0 ? "tool_calls" : "stop",
          usage,
          durationMs: Date.now() - startTime,
        });
        yield {
          type: "done",
          response: {
            content: fullContent,
            toolCalls: Array.from(toolCalls.values()),
            finishReason: toolCalls.size > 0 ? "tool_calls" : "stop",
            usage,
          },
        };
        return;
      } catch (err) {
        if (err instanceof Error) {
          lastError = err;
        } else {
          lastError = new Error(String(err));
        }
        apiLogger.logError({
          message: lastError.message,
          attempt: attempt + 1,
        });
        if (attempt >= maxRetries - 1) throw lastError;
      }
    }

    throw lastError ?? new Error("Stream failed after retries");
  }

  private buildBody(
    messages: Message[],
    tools?: ToolDefinition[],
    options?: LLMOptions,
    stream?: boolean
  ): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: options?.model ?? this.defaultModel,
      messages: messages.map((m) => this.formatMessage(m)),
      stream: stream ?? false,
    };

    if (options?.temperature !== undefined) {
      body.temperature = options.temperature;
    }
    if (options?.maxTokens !== undefined) {
      body.max_tokens = options.maxTokens;
    }
    if (tools && tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
    }

    if (stream) {
      body.stream_options = { include_usage: true };
    }

    return body;
  }

  private formatMessage(msg: Message): Record<string, unknown> {
    const m: Record<string, unknown> = { role: msg.role, content: msg.content };
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      m.tool_calls = msg.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: sanitizeJson(tc.arguments) },
      }));
    }
    if (msg.toolCallId) {
      m.tool_call_id = msg.toolCallId;
    }
    return m;
  }

  private parseResponse(data: Record<string, unknown>): LLMResponse {
    const choice = (data.choices as Record<string, unknown>[])?.[0];
    const message = choice?.message as Record<string, unknown> | undefined;
    const toolCallsRaw = message?.tool_calls as
      | Record<string, unknown>[]
      | undefined;

    const usageRaw = data.usage as Record<string, unknown> | undefined;
    const usage: UsageInfo | undefined = usageRaw
      ? {
          promptTokens: (usageRaw.prompt_tokens as number) ?? 0,
          completionTokens: (usageRaw.completion_tokens as number) ?? 0,
          totalTokens: (usageRaw.total_tokens as number) ?? 0,
        }
      : undefined;

    return {
      content: (message?.content as string) ?? "",
      toolCalls: (toolCallsRaw ?? []).map((tc) => {
        const fn = tc.function as Record<string, unknown>;
        return {
          id: tc.id as string,
          name: fn.name as string,
          arguments: fn.arguments as string,
        };
      }),
      finishReason: choice?.finish_reason as LLMResponse["finishReason"],
      usage,
    };
  }

  private async fetch(
    path: string,
    body: Record<string, unknown>
  ): Promise<Response> {
    const maxRetries = 3;
    const timeoutMs = 60_000;
    let lastError: Error | undefined;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      if (attempt > 0) {
        const delay = Math.min(1000 * 2 ** (attempt - 1), 10_000);
        await new Promise((r) => setTimeout(r, delay));
      }

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        let res: Response;
        try {
          res = await globalThis.fetch(`${this.baseUrl}${path}`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${this.apiKey}`,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }

        if (res.status === 429) {
          const retryAfter = res.headers.get("retry-after");
          const waitMs = retryAfter
            ? parseInt(retryAfter, 10) * 1000
            : Math.min(1000 * 2 ** attempt, 10_000);
          const text = await res.text();
          lastError = new Error(
            `Rate limited (429). Retry after ${waitMs}ms. ${text}`
          );
          if (attempt < maxRetries - 1) {
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          throw lastError;
        }

        if (res.status >= 500) {
          const text = await res.text();
          lastError = new Error(
            `Server error (${res.status}): ${text}`
          );
          apiLogger.logError({ message: lastError.message, status: res.status, attempt });
          if (attempt < maxRetries - 1) continue;
          throw lastError;
        }

        if (!res.ok) {
          const text = await res.text();
          throw new Error(`API error (${res.status}): ${text}`);
        }

        return res;
      } catch (err) {
        if (lastError && err === lastError) throw err;

        if (err instanceof DOMException && err.name === "AbortError") {
          lastError = new Error(
            `Request timed out after ${timeoutMs / 1000}s`
          );
        } else if (err instanceof TypeError && String(err.message).includes("fetch")) {
          lastError = new Error(`Network error: ${err.message}`);
        } else {
          throw err;
        }

        if (attempt >= maxRetries - 1) throw lastError;
      }
    }

    throw lastError ?? new Error("Request failed after retries");
  }
}
