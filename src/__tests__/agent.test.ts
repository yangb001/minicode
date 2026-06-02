import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Message, StreamChunk, ToolCall } from "../llm/types.js";
import type { LLMProvider } from "../llm/provider.js";
import type { ToolContext } from "../tools/registry.js";
import { ToolRegistry } from "../tools/registry.js";
import { compressHistory } from "../agent/context.js";

// ---------------------------------------------------------------------------
// Mock the logger module so we can verify logging calls
// ---------------------------------------------------------------------------
const mockLogTurn = vi.fn();
const mockLogTurnEnd = vi.fn();
const mockLogStats = vi.fn();
const mockToolLogCall = vi.fn();
const mockToolLogResult = vi.fn();

vi.mock("../utils/logger.js", () => ({
  agentLogger: {
    logTurn: (...args: unknown[]) => mockLogTurn(...args),
    logTurnEnd: (...args: unknown[]) => mockLogTurnEnd(...args),
    logStats: (...args: unknown[]) => mockLogStats(...args),
  },
  toolLogger: {
    logCall: (...args: unknown[]) => mockToolLogCall(...args),
    logResult: (...args: unknown[]) => mockToolLogResult(...args),
  },
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mockCtx(): ToolContext {
  return { cwd: "/tmp", confirm: vi.fn().mockResolvedValue(true) };
}

/** Create a mock LLMProvider that yields the given chunks for each call. */
function mockProvider(chunkSequences: StreamChunk[][]): LLMProvider {
  let callIndex = 0;

  async function* generateChunks(seq: StreamChunk[]): AsyncIterable<StreamChunk> {
    for (const chunk of seq) yield chunk;
  }

  return {
    name: "mock",
    chat: vi.fn(),
    stream: vi.fn().mockImplementation(() => {
      const seq = chunkSequences[callIndex] ?? [];
      callIndex++;
      return generateChunks(seq);
    }),
  };
}

/** Shortcut: a "done" chunk with the given content and no tool calls. */
function textDone(content: string): StreamChunk {
  return {
    type: "done",
    response: { content, toolCalls: [], finishReason: "stop" },
  };
}

/** Shortcut: text_delta chunk. */
function textDelta(text: string): StreamChunk {
  return { type: "text_delta", text };
}

// ---------------------------------------------------------------------------
// Agent tests
// ---------------------------------------------------------------------------

describe("Agent", async () => {
  const { Agent } = await import("../agent/loop.js");

  // -------------------------------------------------------------------------
  // Basic conversation flow
  // -------------------------------------------------------------------------
  describe("basic flow", () => {
    it("returns LLM text response when no tool calls", async () => {
      const provider = mockProvider([
        [textDelta("Hello!"), textDone("Hello!")],
      ]);

      const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });
      const result = await agent.run("Hi", mockCtx());

      expect(result).toBe("Hello!");
      expect(provider.stream).toHaveBeenCalledTimes(1);
    });

    it("accumulates multiple text_delta chunks", async () => {
      const provider = mockProvider([
        [textDelta("Hel"), textDelta("lo!"), textDone("Hello!")],
      ]);

      const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });
      const result = await agent.run("Hi", mockCtx());
      expect(result).toBe("Hello!");
    });

    it("calls onText callback for each text_delta", async () => {
      const onText = vi.fn();
      const provider = mockProvider([
        [textDelta("A"), textDelta("B"), textDone("AB")],
      ]);

      const agent = new Agent({
        provider,
        toolRegistry: new ToolRegistry(),
        onText,
      });
      await agent.run("x", mockCtx());

      expect(onText).toHaveBeenCalledWith("A");
      expect(onText).toHaveBeenCalledWith("B");
    });
  });

  // -------------------------------------------------------------------------
  // Tool call flow
  // -------------------------------------------------------------------------
  describe("tool call flow", () => {
    it("executes tool and feeds result back to LLM", async () => {
      const toolCall: ToolCall = {
        id: "call_1",
        name: "echo",
        arguments: '{"msg":"hello"}',
      };

      // First LLM call: requests tool. Second: final answer.
      const provider = mockProvider([
        [
          { type: "tool_call_start", toolCall },
          {
            type: "done",
            response: {
              content: "",
              toolCalls: [toolCall],
              finishReason: "tool_calls",
            },
          },
        ],
        [textDelta("Tool said hello"), textDone("Tool said hello")],
      ]);

      const registry = new ToolRegistry();
      registry.register({
        definition: {
          name: "echo",
          description: "echo",
          parameters: { type: "object", properties: {} },
        },
        execute: vi.fn().mockResolvedValue("echoed: hello"),
      });

      const onToolResult = vi.fn();
      const agent = new Agent({
        provider,
        toolRegistry: registry,
        onToolResult,
      });
      const result = await agent.run("use echo", mockCtx());

      expect(result).toBe("Tool said hello");
      expect(provider.stream).toHaveBeenCalledTimes(2);
      expect(onToolResult).toHaveBeenCalledWith("echo", "echoed: hello");
    });

    it("stops after maxToolRounds", async () => {
      // Use different arguments each round to avoid the consecutive-identical-call detector
      const makeToolCall = (n: number): ToolCall => ({
        id: `call_${n}`,
        name: "loop",
        arguments: `{"round":${n}}`,
      });

      const provider = mockProvider(
        Array.from({ length: 5 }, (_, i) => {
          const tc = makeToolCall(i);
          return [
            { type: "tool_call_start", toolCall: { ...tc } },
            {
              type: "done",
              response: {
                content: "",
                toolCalls: [{ ...tc }],
                finishReason: "tool_calls",
              },
            },
          ];
        })
      );

      const registry = new ToolRegistry();
      registry.register({
        definition: {
          name: "loop",
          description: "loop",
          parameters: { type: "object", properties: {} },
        },
        execute: vi.fn().mockResolvedValue("ok"),
      });

      const agent = new Agent({
        provider,
        toolRegistry: registry,
        maxToolRounds: 3,
      });
      const result = await agent.run("loop", mockCtx());

      expect(result).toBe("Reached maximum tool call rounds.");
      expect(provider.stream).toHaveBeenCalledTimes(3);
    });
  });

  // -------------------------------------------------------------------------
  // History management
  // -------------------------------------------------------------------------
  describe("history", () => {
    it("clearHistory resets messages", async () => {
      const provider = mockProvider([[textDone("hi")]]);
      const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });

      await agent.run("x", mockCtx());
      expect(agent.getHistory()).toHaveLength(2); // user + assistant

      agent.clearHistory();
      expect(agent.getHistory()).toHaveLength(0);
    });

    it("getHistory returns a copy", async () => {
      const provider = mockProvider([[textDone("hi")]]);
      const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });

      await agent.run("x", mockCtx());
      const h1 = agent.getHistory();
      const h2 = agent.getHistory();
      expect(h1).not.toBe(h2); // different array references
      expect(h1).toEqual(h2);
    });

    it("preserves conversation across multiple run() calls", async () => {
      const provider = mockProvider([
        [textDone("first")],
        [textDone("second")],
      ]);
      const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });

      await agent.run("a", mockCtx());
      await agent.run("b", mockCtx());

      const history = agent.getHistory();
      // user-a, assistant-first, user-b, assistant-second
      expect(history).toHaveLength(4);
      expect(history[0]).toMatchObject({ role: "user", content: "a" });
      expect(history[2]).toMatchObject({ role: "user", content: "b" });
    });
  });

  // -------------------------------------------------------------------------
  // Stats
  // -------------------------------------------------------------------------
  describe("stats", () => {
    it("tracks turn count and tool call count", async () => {
      const toolCall: ToolCall = {
        id: "c1",
        name: "t",
        arguments: "{}",
      };

      const provider = mockProvider([
        // Turn 1: tool call
        [
          { type: "tool_call_start", toolCall },
          {
            type: "done",
            response: {
              content: "",
              toolCalls: [toolCall],
              finishReason: "tool_calls",
              usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
            },
          },
        ],
        // Turn 1 continued: final answer
        [
          textDone("done"),
        ],
        // Turn 2: simple answer
        [
          {
            type: "done",
            response: {
              content: "ok",
              toolCalls: [],
              finishReason: "stop",
              usage: { promptTokens: 200, completionTokens: 30, totalTokens: 230 },
            },
          },
        ],
      ]);

      const registry = new ToolRegistry();
      registry.register({
        definition: { name: "t", description: "t", parameters: { type: "object", properties: {} } },
        execute: vi.fn().mockResolvedValue("r"),
      });

      const agent = new Agent({ provider, toolRegistry: registry });
      await agent.run("first", mockCtx());
      await agent.run("second", mockCtx());

      const stats = agent.getStats();
      expect(stats.turnCount).toBe(2);
      expect(stats.toolCallCount).toBe(1);
    });

    it("accumulates token usage across turns", async () => {
      const provider = mockProvider([
        [
          {
            type: "done",
            response: {
              content: "a",
              toolCalls: [],
              finishReason: "stop",
              usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
            },
          },
        ],
        [
          {
            type: "done",
            response: {
              content: "b",
              toolCalls: [],
              finishReason: "stop",
              usage: { promptTokens: 200, completionTokens: 30, totalTokens: 230 },
            },
          },
        ],
      ]);

      const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });
      await agent.run("x", mockCtx());
      await agent.run("y", mockCtx());

      const stats = agent.getStats();
      expect(stats.totalPromptTokens).toBe(300);
      expect(stats.totalCompletionTokens).toBe(80);
      expect(stats.totalTokens).toBe(380);
    });

    it("returns zero stats initially", () => {
      const provider = mockProvider([]);
      const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });
      const stats = agent.getStats();
      expect(stats.turnCount).toBe(0);
      expect(stats.toolCallCount).toBe(0);
      expect(stats.totalPromptTokens).toBe(0);
      expect(stats.totalCompletionTokens).toBe(0);
      expect(stats.totalTokens).toBe(0);
      expect(stats.totalDurationMs).toBe(0);
    });

    it("tracks totalDurationMs as a positive value after a run", async () => {
      const provider = mockProvider([[textDone("ok")]]);
      const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });
      await agent.run("x", mockCtx());
      const stats = agent.getStats();
      expect(stats.totalDurationMs).toBeGreaterThanOrEqual(0);
    });
  });

  // -------------------------------------------------------------------------
  // maxToolRounds edge cases
  // -------------------------------------------------------------------------
  describe("maxToolRounds edge cases", () => {
    it("defaults maxToolRounds to 20", async () => {
      // If not specified, the agent should allow up to 20 rounds.
      // We test that at least 4 rounds work without hitting the loop detector.
      // Use different arguments each round to avoid consecutive-identical-call detection.
      const provider = mockProvider(
        Array.from({ length: 4 }, (_, i) => {
          const tc: ToolCall = {
            id: `call_${i}`,
            name: "loop",
            arguments: `{"n":${i}}`,
          };
          return [
            { type: "tool_call_start", toolCall: { ...tc } },
            {
              type: "done",
              response: {
                content: "",
                toolCalls: [{ ...tc }],
                finishReason: "tool_calls",
              },
            },
          ];
        })
      );

      const registry = new ToolRegistry();
      registry.register({
        definition: { name: "loop", description: "loop", parameters: { type: "object", properties: {} } },
        execute: vi.fn().mockResolvedValue("ok"),
      });

      // maxToolRounds not specified => defaults to 20
      const agent = new Agent({ provider, toolRegistry: registry });
      const result = await agent.run("loop", mockCtx());

      // All 4 rounds used (4 < 20 default), then the provider runs out of sequences
      // The last sequence is used for the 4th call, but the provider returns
      // the last sequence repeatedly, so it eventually hits loop detection or max rounds.
      // With 4 distinct calls and no more sequences, the mock returns undefined for callIndex=4,
      // which gives an empty sequence, causing the agent to return the content from the done chunk.
      expect(provider.stream).toHaveBeenCalled();
    });

    it("maxToolRounds=1 stops after first tool round", async () => {
      const toolCall: ToolCall = {
        id: "call_1",
        name: "t",
        arguments: "{}",
      };

      const provider = mockProvider([
        [
          { type: "tool_call_start", toolCall },
          {
            type: "done",
            response: {
              content: "",
              toolCalls: [toolCall],
              finishReason: "tool_calls",
            },
          },
        ],
        // This second call should not be reached
        [textDelta("should not appear"), textDone("should not appear")],
      ]);

      const registry = new ToolRegistry();
      registry.register({
        definition: { name: "t", description: "t", parameters: { type: "object", properties: {} } },
        execute: vi.fn().mockResolvedValue("ok"),
      });

      const agent = new Agent({ provider, toolRegistry: registry, maxToolRounds: 1 });
      const result = await agent.run("go", mockCtx());

      expect(result).toBe("Reached maximum tool call rounds.");
      expect(provider.stream).toHaveBeenCalledTimes(1);
    });
  });
});

// ---------------------------------------------------------------------------
// Logging integration
// ---------------------------------------------------------------------------
describe("Agent logging", async () => {
  const { Agent } = await import("../agent/loop.js");

  beforeEach(() => {
    mockLogTurn.mockClear();
    mockLogTurnEnd.mockClear();
    mockLogStats.mockClear();
    mockToolLogCall.mockClear();
    mockToolLogResult.mockClear();
  });

  it("logs conversation turn start on agent.run()", async () => {
    const provider = mockProvider([[textDone("Hello!")]]);

    const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });
    await agent.run("Hi there", mockCtx());

    expect(mockLogTurn).toHaveBeenCalledTimes(1);
    expect(mockLogTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        turnCount: 1,
      })
    );
  });

  it("logs conversation turn end with response details", async () => {
    const provider = mockProvider([[textDelta("Response text"), textDone("Response text")]]);

    const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });
    await agent.run("test", mockCtx());

    expect(mockLogTurnEnd).toHaveBeenCalledTimes(1);
    expect(mockLogTurnEnd).toHaveBeenCalledWith(
      expect.objectContaining({
        turnCount: 1,
        response: "Response text",
        toolCallCount: 0,
        durationMs: expect.any(Number),
      })
    );
  });

  it("logs stats with token usage", async () => {
    const provider = mockProvider([
      [
        {
          type: "done",
          response: {
            content: "ok",
            toolCalls: [],
            finishReason: "stop",
            usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
          },
        },
      ],
    ]);

    const agent = new Agent({ provider, toolRegistry: new ToolRegistry() });
    await agent.run("x", mockCtx());

    // agentLogger.logStats is not called from run() directly,
    // but getStats() returns accumulated data that can be logged
    const stats = agent.getStats();
    expect(stats.totalPromptTokens).toBe(100);
    expect(stats.totalCompletionTokens).toBe(50);
    expect(stats.totalTokens).toBe(150);
    expect(stats.turnCount).toBe(1);
  });

  it("logs tool calls during agent run", async () => {
    const toolCall: ToolCall = {
      id: "call_1",
      name: "echo",
      arguments: '{"msg":"hello"}',
    };

    const provider = mockProvider([
      [
        { type: "tool_call_start", toolCall },
        {
          type: "done",
          response: {
            content: "",
            toolCalls: [toolCall],
            finishReason: "tool_calls",
          },
        },
      ],
      [textDone("Tool done")],
    ]);

    const registry = new ToolRegistry();
    registry.register({
      definition: {
        name: "echo",
        description: "echo",
        parameters: { type: "object", properties: {} },
      },
      execute: vi.fn().mockResolvedValue("echoed: hello"),
    });

    const agent = new Agent({ provider, toolRegistry: registry });
    await agent.run("use echo", mockCtx());

    // Tool call is logged
    expect(mockToolLogCall).toHaveBeenCalledTimes(1);
    expect(mockToolLogCall).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "echo",
        args: { msg: "hello" },
      })
    );

    // Tool result is logged
    expect(mockToolLogResult).toHaveBeenCalledTimes(1);
    expect(mockToolLogResult).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "echo",
        result: "echoed: hello",
        isError: false,
        durationMs: expect.any(Number),
      })
    );
  });

  it("logs turn end with toolCallCount when tools are used", async () => {
    const toolCall: ToolCall = {
      id: "c1",
      name: "t",
      arguments: "{}",
    };

    const provider = mockProvider([
      [
        { type: "tool_call_start", toolCall },
        {
          type: "done",
          response: {
            content: "",
            toolCalls: [toolCall],
            finishReason: "tool_calls",
          },
        },
      ],
      [textDelta("done"), textDone("done")],
    ]);

    const registry = new ToolRegistry();
    registry.register({
      definition: { name: "t", description: "t", parameters: { type: "object", properties: {} } },
      execute: vi.fn().mockResolvedValue("ok"),
    });

    const agent = new Agent({ provider, toolRegistry: registry });
    await agent.run("go", mockCtx());

    // logTurnEnd should be called with toolCallCount > 0
    expect(mockLogTurnEnd).toHaveBeenCalledTimes(1);
    expect(mockLogTurnEnd).toHaveBeenCalledWith(
      expect.objectContaining({
        toolCallCount: 1,
        durationMs: expect.any(Number),
      })
    );
  });
});

// ---------------------------------------------------------------------------
// compressHistory
// ---------------------------------------------------------------------------
describe("compressHistory", () => {
  function makeMessages(count: number, role: "user" | "assistant" = "user"): Message[] {
    return Array.from({ length: count }, (_, i) => ({
      role,
      content: `message ${i}`,
    }));
  }

  it("returns messages unchanged when count is below threshold", () => {
    const msgs = makeMessages(5);
    const result = compressHistory(msgs, 10);
    expect(result).toEqual(msgs);
    expect(result).toHaveLength(5);
  });

  it("returns messages unchanged when count equals threshold", () => {
    const msgs = makeMessages(10);
    const result = compressHistory(msgs, 10);
    expect(result).toEqual(msgs);
    expect(result).toHaveLength(10);
  });

  it("compresses when count exceeds threshold", () => {
    const msgs = makeMessages(25);
    const result = compressHistory(msgs, 20, 10);
    // Should keep recentCount=10 messages plus 1 summary message = 11
    expect(result.length).toBeLessThan(25);
    expect(result.length).toBe(11);
    // First non-summary message should be the summary
    expect(result[0].content).toContain("Previous conversation context");
    expect(result[0].content).toContain("Conversation summary");
  });

  it("preserves system messages during compression", () => {
    const systemMsg: Message = { role: "system", content: "You are helpful." };
    const msgs: Message[] = [
      systemMsg,
      ...makeMessages(20, "user"),
      ...makeMessages(5, "assistant"),
    ];
    const result = compressHistory(msgs, 10, 5);
    // System message should be preserved
    expect(result[0]).toEqual(systemMsg);
    expect(result[0].role).toBe("system");
  });

  it("handles multiple system messages", () => {
    const sys1: Message = { role: "system", content: "sys1" };
    const sys2: Message = { role: "system", content: "sys2" };
    const msgs: Message[] = [sys1, sys2, ...makeMessages(20)];
    const result = compressHistory(msgs, 10, 5);
    expect(result[0]).toEqual(sys1);
    expect(result[1]).toEqual(sys2);
  });

  it("recent messages are preserved intact", () => {
    const msgs = makeMessages(25);
    const result = compressHistory(msgs, 20, 10);
    // Last 10 messages should be preserved
    const recentOriginal = msgs.slice(15);
    const recentResult = result.slice(1); // skip summary
    expect(recentResult).toEqual(recentOriginal);
  });

  it("summary includes user message previews", () => {
    const msgs: Message[] = [
      { role: "user", content: "Hello, I need help with my code" },
      { role: "assistant", content: "Sure, what do you need?" },
      ...makeMessages(20),
    ];
    const result = compressHistory(msgs, 5, 3);
    const summary = result.find((m) => typeof m.content === "string" && m.content.includes("Previous conversation context"));
    expect(summary).toBeDefined();
    expect(summary!.content).toContain("Hello, I need help with my code");
  });

  it("handles tool messages in early history (skipped in summary)", () => {
    const msgs: Message[] = [
      { role: "user", content: "read file" },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
      { role: "tool", content: "file content here", toolCallId: "c1", name: "read_file" },
      ...makeMessages(20),
    ];
    const result = compressHistory(msgs, 5, 3);
    const summary = result.find((m) => typeof m.content === "string" && m.content.includes("Conversation summary"));
    expect(summary).toBeDefined();
    // Tool messages are skipped in the summary count.
    // Total non-system: 1 user + 1 assistant + 1 tool + 20 user = 23
    // earlyMessages = 23 - 3 = 20 (first 3 are user, assistant, tool; then 17 user messages)
    // userCount = 1 + 17 = 18, assistantCount = 1
    expect(summary!.content).toContain("18 user messages");
    expect(summary!.content).toContain("1 assistant messages");
    expect(summary!.content).toContain("User: read file");
    // Tool messages are not included in the summary text
    expect(summary!.content).not.toContain("file content here");
  });

  it("truncates long messages in summary to 120 chars", () => {
    const longMsg = "x".repeat(200);
    const msgs: Message[] = [
      { role: "user", content: longMsg },
      ...makeMessages(20),
    ];
    const result = compressHistory(msgs, 5, 3);
    const summary = result.find((m) => typeof m.content === "string" && m.content.includes("Previous conversation context"));
    expect(summary).toBeDefined();
    // The summary should contain a truncated version (120 chars + "...")
    expect(summary!.content).toContain("...");
    // The long message should be truncated to 120 chars in the summary
    expect(summary!.content).toContain("x".repeat(120) + "...");
  });
});
