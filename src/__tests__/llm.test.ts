import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Message, ToolDefinition, StreamChunk } from "../llm/types.js";

// ---------------------------------------------------------------------------
// Mock the logger module so we can verify logging calls
// ---------------------------------------------------------------------------
const mockLogRequest = vi.fn();
const mockLogResponse = vi.fn();
const mockLogError = vi.fn();
const mockLogStreamChunk = vi.fn();

vi.mock("../utils/logger.js", () => ({
  apiLogger: {
    logRequest: (...args: unknown[]) => mockLogRequest(...args),
    logResponse: (...args: unknown[]) => mockLogResponse(...args),
    logError: (...args: unknown[]) => mockLogError(...args),
    logStreamChunk: (...args: unknown[]) => mockLogStreamChunk(...args),
  },
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// ---------------------------------------------------------------------------
// OpenAIProvider - message formatting & response parsing
// We mock globalThis.fetch so no real API calls are made.
// ---------------------------------------------------------------------------

// Helper to collect all chunks from an AsyncIterable
async function collectChunks(
  iter: AsyncIterable<StreamChunk>
): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];
  for await (const chunk of iter) chunks.push(chunk);
  return chunks;
}

// Build a minimal SSE stream response body
function sseBody(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(line + "\n"));
      }
      controller.close();
    },
  });
}

describe("OpenAIProvider", async () => {
  const { OpenAIProvider } = await import("../llm/openai.js");

  const originalFetch = globalThis.fetch;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof globalThis.fetch;
    mockLogRequest.mockClear();
    mockLogResponse.mockClear();
    mockLogError.mockClear();
    mockLogStreamChunk.mockClear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // -------------------------------------------------------------------------
  // chat()
  // -------------------------------------------------------------------------
  describe("chat", () => {
    it("sends correct request body and parses response", async () => {
      const mockResponse = {
        choices: [
          {
            message: { role: "assistant", content: "Hello!" },
            finish_reason: "stop",
          },
        ],
      };

      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(mockResponse), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "test-key" });
      const messages: Message[] = [{ role: "user", content: "Hi" }];

      const result = await provider.chat(messages);

      expect(result.content).toBe("Hello!");
      expect(result.toolCalls).toEqual([]);
      expect(result.finishReason).toBe("stop");

      // Verify request
      const [, init] = fetchSpy.mock.calls[0];
      const body = JSON.parse(init!.body as string);
      expect(body.model).toBe("gpt-4o");
      expect(body.messages[0]).toEqual({ role: "user", content: "Hi" });
      expect(body.stream).toBe(false);
    });

    it("includes tools in request when provided", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "" }, finish_reason: "stop" }],
          }),
          { status: 200 }
        )
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const tools: ToolDefinition[] = [
        {
          name: "my_tool",
          description: "A tool",
          parameters: { type: "object", properties: {} },
        },
      ];

      await provider.chat([{ role: "user", content: "x" }], tools);

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.tools).toHaveLength(1);
      expect(body.tools[0].function.name).toBe("my_tool");
    });

    it("applies LLMOptions (model, temperature, maxTokens)", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "" }, finish_reason: "stop" }],
          }),
          { status: 200 }
        )
      );

      const provider = new OpenAIProvider({ apiKey: "k", defaultModel: "gpt-3.5" });
      await provider.chat(
        [{ role: "user", content: "x" }],
        undefined,
        { model: "gpt-4o", temperature: 0.5, maxTokens: 100 }
      );

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.model).toBe("gpt-4o");
      expect(body.temperature).toBe(0.5);
      expect(body.max_tokens).toBe(100);
    });

    it("throws on non-OK response", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response("Unauthorized", { status: 401 })
      );

      const provider = new OpenAIProvider({ apiKey: "bad" });
      await expect(
        provider.chat([{ role: "user", content: "x" }])
      ).rejects.toThrow("401");
    });

    it("parses tool_calls from response", async () => {
      const mockResponse = {
        choices: [
          {
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "call_1",
                  function: { name: "read_file", arguments: '{"path":"x"}' },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      };

      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(mockResponse), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const result = await provider.chat([{ role: "user", content: "read x" }]);

      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls[0].name).toBe("read_file");
      expect(result.toolCalls[0].arguments).toBe('{"path":"x"}');
      expect(result.finishReason).toBe("tool_calls");
    });
  });

  // -------------------------------------------------------------------------
  // stream()
  // -------------------------------------------------------------------------
  describe("stream", () => {
    it("yields text_delta chunks and a done chunk", async () => {
      const sseLines = [
        'data: {"choices":[{"delta":{"content":"Hello"}}]}',
        'data: {"choices":[{"delta":{"content":" world"}}]}',
        "data: [DONE]",
      ];

      fetchSpy.mockResolvedValueOnce(
        new Response(sseBody(sseLines), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const chunks = await collectChunks(
        provider.stream([{ role: "user", content: "hi" }])
      );

      const textChunks = chunks.filter((c) => c.type === "text_delta");
      expect(textChunks.map((c) => (c as any).text)).toEqual(["Hello", " world"]);

      const done = chunks.find((c) => c.type === "done") as any;
      expect(done).toBeDefined();
      expect(done.response.content).toBe("Hello world");
      expect(done.response.finishReason).toBe("stop");
    });

    it("yields tool_call_start and tool_call_delta for tool calls", async () => {
      const sseLines = [
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"shell","arguments":""}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"co"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"mmand\\":\\"ls\\"}"}}]}}]}',
        "data: [DONE]",
      ];

      fetchSpy.mockResolvedValueOnce(
        new Response(sseBody(sseLines), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const chunks = await collectChunks(
        provider.stream([{ role: "user", content: "list files" }])
      );

      const starts = chunks.filter((c) => c.type === "tool_call_start");
      expect(starts).toHaveLength(1);
      expect((starts[0] as any).toolCall.name).toBe("shell");

      const deltas = chunks.filter((c) => c.type === "tool_call_delta");
      expect(deltas.length).toBeGreaterThanOrEqual(2);

      const done = chunks.find((c) => c.type === "done") as any;
      expect(done.response.toolCalls[0].name).toBe("shell");
      expect(done.response.toolCalls[0].arguments).toBe('{"command":"ls"}');
      expect(done.response.finishReason).toBe("tool_calls");
    });

    it("handles stream with empty body gracefully", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(sseBody(["data: [DONE]"]), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const chunks = await collectChunks(
        provider.stream([{ role: "user", content: "hi" }])
      );

      expect(chunks).toHaveLength(1);
      expect(chunks[0].type).toBe("done");
    });

    it("skips malformed JSON lines", async () => {
      const sseLines = [
        "data: {not valid json",
        'data: {"choices":[{"delta":{"content":"OK"}}]}',
        "data: [DONE]",
      ];

      fetchSpy.mockResolvedValueOnce(
        new Response(sseBody(sseLines), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const chunks = await collectChunks(
        provider.stream([{ role: "user", content: "hi" }])
      );

      const textChunks = chunks.filter((c) => c.type === "text_delta");
      expect(textChunks).toHaveLength(1);
      expect((textChunks[0] as any).text).toBe("OK");
    });
  });

  // -------------------------------------------------------------------------
  // formatMessage
  // -------------------------------------------------------------------------
  describe("formatMessage (via chat)", () => {
    it("formats tool message with toolCallId", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          }),
          { status: 200 }
        )
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      await provider.chat([
        { role: "tool", content: "result", toolCallId: "call_1", name: "shell" },
      ]);

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.messages[0]).toEqual({
        role: "tool",
        content: "result",
        tool_call_id: "call_1",
      });
    });

    it("formats assistant message with toolCalls", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          }),
          { status: 200 }
        )
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      await provider.chat([
        {
          role: "assistant",
          content: "",
          toolCalls: [
            { id: "c1", name: "shell", arguments: '{"command":"ls"}' },
          ],
        },
      ]);

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.messages[0].tool_calls).toHaveLength(1);
      expect(body.messages[0].tool_calls[0].id).toBe("c1");
    });
  });

  // -------------------------------------------------------------------------
  // Stream parsing edge cases
  // -------------------------------------------------------------------------
  describe("stream parsing edge cases", () => {
    it("handles usage info in stream", async () => {
      const sseLines = [
        'data: {"choices":[{"delta":{"content":"Hi"}}]}',
        'data: {"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15},"choices":[]}',
        "data: [DONE]",
      ];

      fetchSpy.mockResolvedValueOnce(
        new Response(sseBody(sseLines), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const chunks = await collectChunks(
        provider.stream([{ role: "user", content: "hi" }])
      );

      const done = chunks.find((c) => c.type === "done") as any;
      expect(done).toBeDefined();
      expect(done.response.usage).toBeDefined();
      expect(done.response.usage.promptTokens).toBe(10);
      expect(done.response.usage.completionTokens).toBe(5);
      expect(done.response.usage.totalTokens).toBe(15);
    });

    it("handles stream with empty lines and non-data lines", async () => {
      const sseLines = [
        "",
        ": comment line",
        'data: {"choices":[{"delta":{"content":"OK"}}]}',
        "",
        "data: [DONE]",
      ];

      fetchSpy.mockResolvedValueOnce(
        new Response(sseBody(sseLines), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const chunks = await collectChunks(
        provider.stream([{ role: "user", content: "hi" }])
      );

      const textChunks = chunks.filter((c) => c.type === "text_delta");
      expect(textChunks).toHaveLength(1);
      expect((textChunks[0] as any).text).toBe("OK");
    });

    it("handles multiple tool calls in a single stream", async () => {
      const sseLines = [
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":""}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":\\"a.txt\\"}"}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"c2","function":{"name":"write_file","arguments":""}}]}}]}',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"{\\"path\\":\\"b.txt\\"}"}}]}}]}',
        "data: [DONE]",
      ];

      fetchSpy.mockResolvedValueOnce(
        new Response(sseBody(sseLines), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const chunks = await collectChunks(
        provider.stream([{ role: "user", content: "do stuff" }])
      );

      const starts = chunks.filter((c) => c.type === "tool_call_start");
      expect(starts).toHaveLength(2);
      expect((starts[0] as any).toolCall.name).toBe("read_file");
      expect((starts[1] as any).toolCall.name).toBe("write_file");

      const done = chunks.find((c) => c.type === "done") as any;
      expect(done.response.toolCalls).toHaveLength(2);
      expect(done.response.finishReason).toBe("tool_calls");
    });

    it("handles stream chunk with missing delta gracefully", async () => {
      const sseLines = [
        'data: {"choices":[{}]}',
        'data: {"choices":[{"delta":{"content":"OK"}}]}',
        "data: [DONE]",
      ];

      fetchSpy.mockResolvedValueOnce(
        new Response(sseBody(sseLines), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const chunks = await collectChunks(
        provider.stream([{ role: "user", content: "hi" }])
      );

      const textChunks = chunks.filter((c) => c.type === "text_delta");
      expect(textChunks).toHaveLength(1);
    });

    it("throws error when response body is null", async () => {
      // Create a mock Response-like object with null body
      const res = {
        status: 200,
        ok: true,
        body: null,
        json: () => Promise.resolve({}),
        text: () => Promise.resolve(""),
        headers: new Headers(),
      } as unknown as Response;
      fetchSpy.mockImplementation(() => Promise.resolve(res));

      const provider = new OpenAIProvider({ apiKey: "k" });
      const iter = provider.stream([{ role: "user", content: "x" }]);
      const iterator = iter[Symbol.asyncIterator]();
      await expect(iterator.next()).rejects.toThrow("No response body");
    }, 10000);
  });

  // -------------------------------------------------------------------------
  // Retry logic
  // -------------------------------------------------------------------------
  describe("retry logic", () => {
    it("retries on 500 server error", async () => {
      fetchSpy
        .mockResolvedValueOnce(
          new Response("Internal Server Error", { status: 500 })
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
            }),
            { status: 200 }
          )
        );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const result = await provider.chat([{ role: "user", content: "x" }]);

      expect(result.content).toBe("OK");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("retries on 502 bad gateway", async () => {
      fetchSpy
        .mockResolvedValueOnce(new Response("Bad Gateway", { status: 502 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
            }),
            { status: 200 }
          )
        );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const result = await provider.chat([{ role: "user", content: "x" }]);

      expect(result.content).toBe("OK");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("retries on 429 rate limit", async () => {
      fetchSpy
        .mockResolvedValueOnce(
          new Response("Rate limited", {
            status: 429,
            headers: { "retry-after": "1" },
          })
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
            }),
            { status: 200 }
          )
        );

      const provider = new OpenAIProvider({ apiKey: "k" });
      const result = await provider.chat([{ role: "user", content: "x" }]);

      expect(result.content).toBe("OK");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("throws after max retries exhausted on 500", async () => {
      // Use mockImplementation to create fresh Response objects each time
      // (Response body can only be read once)
      fetchSpy.mockImplementation(() =>
        Promise.resolve(new Response("Server Error", { status: 500 }))
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      await expect(
        provider.chat([{ role: "user", content: "x" }])
      ).rejects.toThrow("Server error (500)");

      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it("throws after max retries exhausted on 429", async () => {
      fetchSpy.mockImplementation(() =>
        Promise.resolve(new Response("Rate limited", { status: 429 }))
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      await expect(
        provider.chat([{ role: "user", content: "x" }])
      ).rejects.toThrow("Rate limited");

      // Should have retried (more than 1 call)
      expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(3);
    }, 15000);

    it("does not retry on 400 client error", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response("Bad Request", { status: 400 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      await expect(
        provider.chat([{ role: "user", content: "x" }])
      ).rejects.toThrow("400");

      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("does not retry on 401 unauthorized", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response("Unauthorized", { status: 401 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      await expect(
        provider.chat([{ role: "user", content: "x" }])
      ).rejects.toThrow("401");

      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // Timeout and network error handling
  // -------------------------------------------------------------------------
  describe("timeout and network error handling", () => {
    it("retries on network error (TypeError with fetch)", async () => {
      let callCount = 0;
      fetchSpy.mockImplementation(() => {
        callCount++;
        if (callCount <= 1) {
          return Promise.reject(new TypeError("fetch failed"));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
            }),
            { status: 200 }
          )
        );
      });

      const provider = new OpenAIProvider({ apiKey: "k" });
      const result = await provider.chat([{ role: "user", content: "x" }]);

      expect(result.content).toBe("OK");
      // Should have retried at least once
      expect(callCount).toBeGreaterThanOrEqual(2);
    }, 15000);

    it("throws after max retries on network error", async () => {
      // Use mockImplementation to count calls explicitly
      let callCount = 0;
      fetchSpy.mockImplementation(() => {
        callCount++;
        return Promise.reject(new TypeError("fetch failed"));
      });

      const provider = new OpenAIProvider({ apiKey: "k" });
      await expect(
        provider.chat([{ role: "user", content: "x" }])
      ).rejects.toThrow("Network error");

      expect(callCount).toBe(3);
    }, 15000);

    it("passes non-fetch/non-abort errors through immediately", async () => {
      fetchSpy.mockRejectedValueOnce(new Error("Unexpected error"));

      const provider = new OpenAIProvider({ apiKey: "k" });
      await expect(
        provider.chat([{ role: "user", content: "x" }])
      ).rejects.toThrow("Unexpected error");

      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // buildBody edge cases
  // -------------------------------------------------------------------------
  describe("buildBody edge cases", () => {
    it("uses default model when no model specified in options", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "" }, finish_reason: "stop" }],
          }),
          { status: 200 }
        )
      );

      const provider = new OpenAIProvider({
        apiKey: "k",
        defaultModel: "gpt-3.5-turbo",
      });
      await provider.chat([{ role: "user", content: "x" }]);

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.model).toBe("gpt-3.5-turbo");
    });

    it("does not include tools when empty array provided", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "" }, finish_reason: "stop" }],
          }),
          { status: 200 }
        )
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      await provider.chat([{ role: "user", content: "x" }], []);

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.tools).toBeUndefined();
    });

    it("includes stream_options in stream mode", async () => {
      const sseLines = ["data: [DONE]"];
      fetchSpy.mockResolvedValueOnce(
        new Response(sseBody(sseLines), { status: 200 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      await collectChunks(provider.stream([{ role: "user", content: "x" }]));

      const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
      expect(body.stream).toBe(true);
      expect(body.stream_options).toEqual({ include_usage: true });
    });

    it("applies custom baseUrl", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "" }, finish_reason: "stop" }],
          }),
          { status: 200 }
        )
      );

      const provider = new OpenAIProvider({
        apiKey: "k",
        baseUrl: "https://custom.api.com/v2",
      });
      await provider.chat([{ role: "user", content: "x" }]);

      const url = fetchSpy.mock.calls[0][0] as string;
      expect(url).toBe("https://custom.api.com/v2/chat/completions");
    });
  });

  // -------------------------------------------------------------------------
  // Logging integration
  // -------------------------------------------------------------------------
  describe("logging", () => {
    it("logs API request to log file on chat call", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "Hi!" }, finish_reason: "stop" }],
          }),
          { status: 200 }
        )
      );

      const provider = new OpenAIProvider({ apiKey: "sk-secret-key" });
      await provider.chat([{ role: "user", content: "Hello" }]);

      expect(mockLogRequest).toHaveBeenCalledTimes(1);
      expect(mockLogRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "gpt-4o",
          messages: expect.any(Array),
          stream: false,
        })
      );
    });

    it("logs API response to log file on chat call", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: { role: "assistant", content: "Response text" },
                finish_reason: "stop",
              },
            ],
          }),
          { status: 200 }
        )
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      await provider.chat([{ role: "user", content: "test" }]);

      expect(mockLogResponse).toHaveBeenCalledTimes(1);
      expect(mockLogResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "gpt-4o",
          content: "Response text",
          finishReason: "stop",
          durationMs: expect.any(Number),
        })
      );
    });

    it("logs API error on failed request", async () => {
      fetchSpy.mockResolvedValueOnce(
        new Response("Internal Server Error", { status: 500 })
      );

      const provider = new OpenAIProvider({ apiKey: "k" });
      await expect(
        provider.chat([{ role: "user", content: "x" }])
      ).rejects.toThrow();

      expect(mockLogError).toHaveBeenCalled();
      expect(mockLogError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining("500"),
        })
      );
    });
  });
});
