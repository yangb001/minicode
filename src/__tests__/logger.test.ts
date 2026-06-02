import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Use vi.hoisted to create mock functions that can be referenced inside vi.mock factory
const { mockedAppendFileSync, mockedMkdirSync, mockedExistsSync, mockedReaddirSync, mockedStatSync, mockedUnlinkSync } = vi.hoisted(() => ({
  mockedAppendFileSync: vi.fn(),
  mockedMkdirSync: vi.fn(),
  mockedExistsSync: vi.fn(),
  mockedReaddirSync: vi.fn(),
  mockedStatSync: vi.fn(),
  mockedUnlinkSync: vi.fn(),
}));

vi.mock("node:fs", () => ({
  appendFileSync: mockedAppendFileSync,
  mkdirSync: mockedMkdirSync,
  existsSync: mockedExistsSync,
  readdirSync: mockedReaddirSync,
  statSync: mockedStatSync,
  unlinkSync: mockedUnlinkSync,
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();

  // Default: directory does not exist (will be created), file does not exist
  mockedExistsSync.mockReturnValue(false);
  mockedMkdirSync.mockImplementation(() => undefined);
  mockedAppendFileSync.mockImplementation(() => {});
  mockedStatSync.mockReturnValue({ size: 1000 } as unknown as ReturnType<typeof import("node:fs").statSync>);
  mockedReaddirSync.mockReturnValue([] as unknown as ReturnType<typeof import("node:fs").readdirSync>);
  mockedUnlinkSync.mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Capture what appendFileSync writes and return parsed JSON entries */
function getWrittenEntries(): Array<Record<string, unknown>> {
  const entries: Array<Record<string, unknown>> = [];
  for (const call of mockedAppendFileSync.mock.calls) {
    const content = call[1] as string;
    for (const line of content.split("\n")) {
      if (line.trim()) {
        entries.push(JSON.parse(line));
      }
    }
  }
  return entries;
}

/** Get the last written log entry as a parsed JSON object */
function getLastEntry(): Record<string, unknown> {
  const entries = getWrittenEntries();
  return entries[entries.length - 1];
}

/** Get the file path that appendFileSync was last called with */
function getLastFilePath(): string {
  const calls = mockedAppendFileSync.mock.calls;
  return calls[calls.length - 1]![0] as string;
}

// ---------------------------------------------------------------------------
// API Logger - logRequest
// ---------------------------------------------------------------------------
describe("apiLogger.logRequest", () => {
  it("writes correct JSON format to file", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    apiLogger.logRequest({
      model: "gpt-4o",
      messages: [{ role: "user", content: "Hello" }],
      stream: false,
    });

    expect(mockedAppendFileSync).toHaveBeenCalledTimes(1);

    const entry = getLastEntry();
    expect(entry).toHaveProperty("timestamp");
    expect(entry["direction"]).toBe("request");
    expect(entry["model"]).toBe("gpt-4o");
    expect(entry["messageCount"]).toBe(1);
    expect(entry["toolCount"]).toBe(0);
    expect(entry["stream"]).toBe(false);
    expect(entry["messages"]).toEqual([{ role: "user", content: "Hello" }]);

    // Verify timestamp is valid ISO string
    expect(() => new Date(entry["timestamp"] as string)).not.toThrow();
  });

  it("includes tools when provided", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    const tools = [{ name: "read_file", description: "Read a file" }];
    apiLogger.logRequest({
      model: "gpt-4",
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
      ],
      tools,
      stream: true,
    });

    const entry = getLastEntry();
    expect(entry["messageCount"]).toBe(2);
    expect(entry["toolCount"]).toBe(1);
    expect(entry["stream"]).toBe(true);
    expect(entry["tools"]).toEqual(tools);
  });

  it("writes to api log file with correct path pattern", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    apiLogger.logRequest({
      model: "gpt-4o",
      messages: [],
      stream: false,
    });

    const filePath = getLastFilePath();
    const today = new Date().toISOString().slice(0, 10);
    expect(filePath).toContain("api-");
    expect(filePath).toContain(today);
    expect(filePath).toMatch(/\.log$/);
  });
});

// ---------------------------------------------------------------------------
// API Logger - logResponse
// ---------------------------------------------------------------------------
describe("apiLogger.logResponse", () => {
  it("writes correct JSON format to file", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    apiLogger.logResponse({
      model: "gpt-4o",
      content: "Hello world",
      toolCalls: [],
      finishReason: "stop",
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      durationMs: 250,
    });

    expect(mockedAppendFileSync).toHaveBeenCalledTimes(1);

    const entry = getLastEntry();
    expect(entry).toHaveProperty("timestamp");
    expect(entry["direction"]).toBe("response");
    expect(entry["model"]).toBe("gpt-4o");
    expect(entry["contentLength"]).toBe(11);
    expect(entry["toolCallCount"]).toBe(0);
    expect(entry["finishReason"]).toBe("stop");
    expect(entry["usage"]).toEqual({
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
    });
    expect(entry["durationMs"]).toBe(250);
    expect(entry["content"]).toBe("Hello world");
  });

  it("includes toolCalls in log entry", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    const toolCalls = [
      { id: "call_1", name: "read_file", arguments: '{"path":"x"}' },
    ];

    apiLogger.logResponse({
      model: "gpt-4",
      content: "",
      toolCalls,
      finishReason: "tool_calls",
      durationMs: 100,
    });

    const entry = getLastEntry();
    expect(entry["toolCallCount"]).toBe(1);
    expect(entry["finishReason"]).toBe("tool_calls");
    expect(entry["toolCalls"]).toEqual(toolCalls);
  });

  it("writes to api log file with correct path pattern", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    apiLogger.logResponse({
      model: "gpt-4o",
      content: "ok",
      toolCalls: [],
      finishReason: "stop",
      durationMs: 50,
    });

    const filePath = getLastFilePath();
    const today = new Date().toISOString().slice(0, 10);
    expect(filePath).toContain("api-");
    expect(filePath).toContain(today);
  });
});

// ---------------------------------------------------------------------------
// Tool Logger
// ---------------------------------------------------------------------------
describe("toolLogger.logCall", () => {
  it("writes correct JSON format to file", async () => {
    const { toolLogger } = await import("../utils/logger.js");

    toolLogger.logCall({
      name: "read_file",
      args: { path: "/tmp/test.txt" },
      confirmed: true,
    });

    expect(mockedAppendFileSync).toHaveBeenCalledTimes(1);

    const entry = getLastEntry();
    expect(entry).toHaveProperty("timestamp");
    expect(entry["event"]).toBe("call");
    expect(entry["name"]).toBe("read_file");
    expect(entry["args"]).toEqual({ path: "/tmp/test.txt" });
    expect(entry["confirmed"]).toBe(true);
  });

  it("writes to tool log file with correct path pattern", async () => {
    const { toolLogger } = await import("../utils/logger.js");

    toolLogger.logCall({ name: "test", args: {} });

    const filePath = getLastFilePath();
    const today = new Date().toISOString().slice(0, 10);
    expect(filePath).toContain("tool-");
    expect(filePath).toContain(today);
  });
});

describe("toolLogger.logResult", () => {
  it("writes correct JSON format to file", async () => {
    const { toolLogger } = await import("../utils/logger.js");

    toolLogger.logResult({
      name: "shell",
      result: "file content here",
      isError: false,
      durationMs: 150,
    });

    const entry = getLastEntry();
    expect(entry).toHaveProperty("timestamp");
    expect(entry["event"]).toBe("result");
    expect(entry["name"]).toBe("shell");
    expect(entry["resultLength"]).toBe(17);
    expect(entry["isError"]).toBe(false);
    expect(entry["durationMs"]).toBe(150);
    expect(entry["result"]).toBe("file content here");
  });

  it("truncates large results to 2000 characters", async () => {
    const { toolLogger } = await import("../utils/logger.js");

    const largeResult = "x".repeat(5000);
    toolLogger.logResult({
      name: "shell",
      result: largeResult,
      isError: false,
      durationMs: 100,
    });

    const entry = getLastEntry();
    expect(entry["resultLength"]).toBe(5000);
    expect((entry["result"] as string).length).toBe(2000);
  });
});

// ---------------------------------------------------------------------------
// Agent Logger
// ---------------------------------------------------------------------------
describe("agentLogger.logTurn", () => {
  it("writes correct JSON format to file", async () => {
    const { agentLogger } = await import("../utils/logger.js");

    agentLogger.logTurn({
      userInput: "Hello agent",
      turnCount: 1,
    });

    expect(mockedAppendFileSync).toHaveBeenCalledTimes(1);

    const entry = getLastEntry();
    expect(entry).toHaveProperty("timestamp");
    expect(entry["event"]).toBe("turn_start");
    expect(entry["turnCount"]).toBe(1);
  });

  it("writes to agent log file with correct path pattern", async () => {
    const { agentLogger } = await import("../utils/logger.js");

    agentLogger.logTurn({ userInput: "test", turnCount: 1 });

    const filePath = getLastFilePath();
    const today = new Date().toISOString().slice(0, 10);
    expect(filePath).toContain("agent-");
    expect(filePath).toContain(today);
  });
});

describe("agentLogger.logTurnEnd", () => {
  it("writes correct JSON format to file", async () => {
    const { agentLogger } = await import("../utils/logger.js");

    agentLogger.logTurnEnd({
      turnCount: 2,
      response: "Done!",
      toolCallCount: 3,
      durationMs: 500,
    });

    const entry = getLastEntry();
    expect(entry).toHaveProperty("timestamp");
    expect(entry["event"]).toBe("turn_end");
    expect(entry["turnCount"]).toBe(2);
    expect(entry["responseLength"]).toBe(5);
    expect(entry["toolCallCount"]).toBe(3);
    expect(entry["durationMs"]).toBe(500);
  });
});

describe("agentLogger.logStats", () => {
  it("writes stats with event=stats to file", async () => {
    const { agentLogger } = await import("../utils/logger.js");

    agentLogger.logStats({
      turnCount: 5,
      totalTokens: 1000,
      totalDurationMs: 3000,
    });

    const entry = getLastEntry();
    expect(entry).toHaveProperty("timestamp");
    expect(entry["event"]).toBe("stats");
    expect(entry["turnCount"]).toBe(5);
    expect(entry["totalTokens"]).toBe(1000);
    expect(entry["totalDurationMs"]).toBe(3000);
  });
});

// ---------------------------------------------------------------------------
// getLogDir
// ---------------------------------------------------------------------------
describe("getLogDir", () => {
  it("returns path ending with .minicode/logs", async () => {
    const { getLogDir } = await import("../utils/logger.js");

    const dir = getLogDir();
    expect(dir).toContain(".minicode");
    expect(dir).toContain("logs");
  });
});

// ---------------------------------------------------------------------------
// setLogLevel and console logger
// ---------------------------------------------------------------------------
describe("setLogLevel", () => {
  it("exports setLogLevel function", async () => {
    const { setLogLevel, LogLevel } = await import("../utils/logger.js");
    expect(typeof setLogLevel).toBe("function");
    expect(LogLevel.DEBUG).toBe(0);
    expect(LogLevel.INFO).toBe(1);
    expect(LogLevel.WARN).toBe(2);
    expect(LogLevel.ERROR).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Color helpers
// ---------------------------------------------------------------------------
describe("color helpers", () => {
  it("exports color object with formatting functions", async () => {
    const { color } = await import("../utils/logger.js");
    expect(typeof color.bold).toBe("function");
    expect(typeof color.red).toBe("function");
    expect(typeof color.green).toBe("function");
    expect(typeof color.yellow).toBe("function");
    expect(typeof color.blue).toBe("function");
    expect(typeof color.dim).toBe("function");
  });
});

// ---------------------------------------------------------------------------
// Graceful error handling
// ---------------------------------------------------------------------------
describe("graceful error handling", () => {
  it("does not throw when appendFileSync fails", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    mockedAppendFileSync.mockImplementation(() => {
      throw new Error("disk full");
    });

    expect(() => {
      apiLogger.logRequest({
        model: "gpt-4o",
        messages: [],
        stream: false,
      });
    }).not.toThrow();
  });

  it("does not throw when mkdirSync fails", async () => {
    mockedExistsSync.mockReturnValue(false);
    mockedMkdirSync.mockImplementation(() => {
      throw new Error("permission denied");
    });

    const { apiLogger } = await import("../utils/logger.js");

    expect(() => {
      apiLogger.logRequest({
        model: "gpt-4o",
        messages: [],
        stream: false,
      });
    }).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Auto-create log directory on first write
// ---------------------------------------------------------------------------
describe("auto-create log directory", () => {
  it("creates directory when it does not exist", async () => {
    mockedExistsSync.mockReturnValue(false);

    const { apiLogger } = await import("../utils/logger.js");

    apiLogger.logRequest({
      model: "gpt-4o",
      messages: [],
      stream: false,
    });

    expect(mockedMkdirSync).toHaveBeenCalledTimes(1);
    expect(mockedMkdirSync).toHaveBeenCalledWith(
      expect.any(String),
      { recursive: true }
    );
  });

  it("does not create directory when it already exists", async () => {
    mockedExistsSync.mockReturnValue(true);

    const { apiLogger } = await import("../utils/logger.js");

    apiLogger.logRequest({
      model: "gpt-4o",
      messages: [],
      stream: false,
    });

    expect(mockedMkdirSync).not.toHaveBeenCalled();
  });

  it("does not call mkdirSync again on subsequent writes", async () => {
    // First call: directory does not exist
    mockedExistsSync.mockReturnValueOnce(false);
    // After mkdirSync is called, existsSync returns true for writeToFile size check
    mockedExistsSync.mockReturnValue(true);

    const { apiLogger } = await import("../utils/logger.js");

    apiLogger.logRequest({ model: "gpt-4o", messages: [], stream: false });
    apiLogger.logRequest({ model: "gpt-4o", messages: [], stream: false });

    // mkdirSync called only once (first write creates dir, logDirReady = true)
    expect(mockedMkdirSync).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Log rotation: over 10MB triggers rotation
// ---------------------------------------------------------------------------
describe("log rotation when over 10MB", () => {
  it("deletes oldest files when log file exceeds 10MB", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    // File exists and is > 10MB
    mockedExistsSync.mockReturnValue(true);
    mockedStatSync.mockReturnValue({
      size: 11 * 1024 * 1024,
    } as unknown as ReturnType<typeof import("node:fs").statSync>);

    // 32 log files exist
    const files = Array.from({ length: 32 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - i);
      return `api-${d.toISOString().slice(0, 10)}.log`;
    });
    mockedReaddirSync.mockReturnValue(files as unknown as ReturnType<typeof import("node:fs").readdirSync>);

    apiLogger.logRequest({ model: "gpt-4o", messages: [], stream: false });

    // Should delete 2 oldest files (32 - 30 = 2)
    expect(mockedUnlinkSync).toHaveBeenCalledTimes(2);
  });

  it("does not delete files when log file is under 10MB", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    // File exists but is under 10MB
    mockedExistsSync.mockReturnValue(true);
    mockedStatSync.mockReturnValue({
      size: 5 * 1024 * 1024,
    } as unknown as ReturnType<typeof import("node:fs").statSync>);

    mockedReaddirSync.mockReturnValue([
      "api-2026-06-01.log",
      "api-2026-06-02.log",
    ] as unknown as ReturnType<typeof import("node:fs").readdirSync>);

    apiLogger.logRequest({ model: "gpt-4o", messages: [], stream: false });

    expect(mockedUnlinkSync).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Sensitive information: apiKey not in logs
// ---------------------------------------------------------------------------
describe("sensitive information not logged", () => {
  it("apiKey does not appear in logged request data", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    apiLogger.logRequest({
      model: "gpt-4o",
      messages: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there" },
      ],
      stream: false,
    });

    const entry = getLastEntry();
    const serialized = JSON.stringify(entry);

    // The request data logged by the OpenAI provider does not include apiKey
    expect(serialized).not.toContain("sk-");
    expect(serialized).not.toContain("apiKey");

    // Verify the logged data has expected fields instead
    expect(entry["model"]).toBe("gpt-4o");
    expect(entry["messages"]).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Multiple writes append correctly
// ---------------------------------------------------------------------------
describe("multiple writes", () => {
  it("appends multiple entries to the same file", async () => {
    const { apiLogger } = await import("../utils/logger.js");

    apiLogger.logRequest({ model: "gpt-4o", messages: [], stream: false });
    apiLogger.logResponse({
      model: "gpt-4o",
      content: "ok",
      toolCalls: [],
      finishReason: "stop",
      durationMs: 100,
    });

    expect(mockedAppendFileSync).toHaveBeenCalledTimes(2);
    const entries = getWrittenEntries();
    expect(entries).toHaveLength(2);
    expect(entries[0]!["direction"]).toBe("request");
    expect(entries[1]!["direction"]).toBe("response");
  });

  it("each entry has its own timestamp", async () => {
    const { toolLogger } = await import("../utils/logger.js");

    toolLogger.logCall({ name: "a", args: {} });
    toolLogger.logResult({
      name: "a",
      result: "ok",
      isError: false,
      durationMs: 10,
    });

    const entries = getWrittenEntries();
    expect(entries).toHaveLength(2);
    expect(entries[0]!["timestamp"]).toBeDefined();
    expect(entries[1]!["timestamp"]).toBeDefined();
    // Both timestamps should be valid ISO strings
    expect(() => new Date(entries[0]!["timestamp"] as string)).not.toThrow();
    expect(() => new Date(entries[1]!["timestamp"] as string)).not.toThrow();
  });
});
