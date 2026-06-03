import { appendFileSync, mkdirSync, existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { resolve, join } from "node:path";

export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3,
}

let level: LogLevel = LogLevel.INFO;

export function setLogLevel(l: LogLevel): void {
  level = l;
}

// ── ANSI color helpers ───────────────────────────────────────────────────────
const NO_COLOR = !!process.env["NO_COLOR"];

function wrap(code: string, text: string): string {
  if (NO_COLOR) return text;
  return `\x1b[${code}m${text}\x1b[0m`;
}

export const color = {
  bold: (text: string) => wrap("1", text),
  dim: (text: string) => wrap("2", text),
  red: (text: string) => wrap("31", text),
  green: (text: string) => wrap("32", text),
  yellow: (text: string) => wrap("33", text),
  blue: (text: string) => wrap("34", text),
  magenta: (text: string) => wrap("35", text),
  cyan: (text: string) => wrap("36", text),
  gray: (text: string) => wrap("90", text),
};

// ── File Logger ──────────────────────────────────────────────────────────────

const LOG_DIR = resolve(
  process.env.HOME ?? process.env.USERPROFILE ?? ".",
  ".minicode",
  "logs"
);

const MAX_LOG_FILES = 30; // keep last 30 days
const MAX_LOG_SIZE = 10 * 1024 * 1024; // 10MB per file

let logDirReady = false;

function ensureLogDir(): void {
  if (logDirReady) return;
  if (!existsSync(LOG_DIR)) {
    mkdirSync(LOG_DIR, { recursive: true });
  }
  logDirReady = true;
}

function getLogFilePath(type: string): string {
  const date = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  return join(LOG_DIR, `${type}-${date}.log`);
}

function rotateLogs(type: string): void {
  try {
    const files = readdirSync(LOG_DIR)
      .filter((f) => f.startsWith(`${type}-`) && f.endsWith(".log"))
      .sort();

    while (files.length > MAX_LOG_FILES) {
      const oldest = files.shift()!;
      unlinkSync(join(LOG_DIR, oldest));
    }
  } catch {
    // ignore rotation errors
  }
}

// ── Sensitive field redaction ────────────────────────────────────────────────

const SENSITIVE_KEYS = new Set([
  "apikey", "api_key", "apiKey", "authorization", "token", "secret", "password",
]);

function redactSensitive(obj: unknown, depth: number = 0): unknown {
  if (depth > 10) return obj; // prevent infinite recursion
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === "string") return obj;

  if (Array.isArray(obj)) {
    return obj.map((item) => redactSensitive(item, depth + 1));
  }

  if (typeof obj === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key) && typeof value === "string" && value.length > 4) {
        result[key] = `${value.slice(0, 2)}${"*".repeat(value.length - 4)}${value.slice(-2)}`;
      } else {
        result[key] = redactSensitive(value, depth + 1);
      }
    }
    return result;
  }

  return obj;
}

function writeToFile(type: string, data: Record<string, unknown>): void {
  try {
    ensureLogDir();
    const filePath = getLogFilePath(type);

    // Check file size for rotation
    if (existsSync(filePath)) {
      const stat = statSync(filePath);
      if (stat.size > MAX_LOG_SIZE) {
        rotateLogs(type);
      }
    }

    const sanitized = redactSensitive(data) as Record<string, unknown>;
    const entry = JSON.stringify({
      timestamp: new Date().toISOString(),
      ...sanitized,
    });

    appendFileSync(filePath, entry + "\n", "utf-8");
  } catch {
    // silently ignore file logging errors
  }
}

// ── API Request/Response Logger ──────────────────────────────────────────────

export const apiLogger = {
  logRequest(params: {
    model: string;
    messages: unknown[];
    tools?: unknown[];
    stream: boolean;
  }): void {
    writeToFile("api", {
      direction: "request",
      model: params.model,
      messageCount: params.messages.length,
      toolCount: params.tools?.length ?? 0,
      stream: params.stream,
      messages: params.messages,
      tools: params.tools,
    });
  },

  logResponse(params: {
    model: string;
    content: string;
    toolCalls: unknown[];
    finishReason: string | null;
    usage?: unknown;
    durationMs: number;
  }): void {
    writeToFile("api", {
      direction: "response",
      model: params.model,
      contentLength: params.content.length,
      toolCallCount: params.toolCalls.length,
      finishReason: params.finishReason,
      usage: params.usage,
      durationMs: params.durationMs,
      content: params.content,
      toolCalls: params.toolCalls,
    });
  },

  logError(error: { message: string; status?: number; attempt?: number }): void {
    writeToFile("api", { direction: "error", ...error });
  },
};

// ── Tool Logger ──────────────────────────────────────────────────────────────

export const toolLogger = {
  logCall(params: {
    name: string;
    args: Record<string, unknown>;
    confirmed?: boolean;
  }): void {
    writeToFile("tool", {
      event: "call",
      name: params.name,
      args: params.args,
      confirmed: params.confirmed,
    });
  },

  logResult(params: {
    name: string;
    result: string;
    isError: boolean;
    durationMs: number;
  }): void {
    writeToFile("tool", {
      event: "result",
      name: params.name,
      resultLength: params.result.length,
      isError: params.isError,
      durationMs: params.durationMs,
      result: params.result.slice(0, 2000), // truncate large results
    });
  },
};

// ── Agent Logger ─────────────────────────────────────────────────────────────

export const agentLogger = {
  logTurn(params: { userInput: string; turnCount: number }): void {
    writeToFile("agent", {
      event: "turn_start",
      turnCount: params.turnCount,
      userInput: params.userInput,
    });
  },

  logTurnEnd(params: {
    turnCount: number;
    response: string;
    toolCallCount: number;
    durationMs: number;
  }): void {
    writeToFile("agent", {
      event: "turn_end",
      turnCount: params.turnCount,
      responseLength: params.response.length,
      toolCallCount: params.toolCallCount,
      durationMs: params.durationMs,
    });
  },

  logStats(stats: Record<string, unknown>): void {
    writeToFile("agent", { event: "stats", ...stats });
  },
};

// ── Console Logger ───────────────────────────────────────────────────────────

export const logger = {
  debug: (...args: unknown[]) => {
    if (level <= LogLevel.DEBUG) console.debug(color.gray("[DEBUG]"), ...args);
  },
  info: (...args: unknown[]) => {
    if (level <= LogLevel.INFO) console.log(color.blue("[INFO]"), ...args);
  },
  warn: (...args: unknown[]) => {
    if (level <= LogLevel.WARN) console.warn(color.yellow("[WARN]"), ...args);
  },
  error: (...args: unknown[]) => {
    if (level <= LogLevel.ERROR) console.error(color.red("[ERROR]"), ...args);
  },
};

// ── Plugin Logger ───────────────────────────────────────────────────────────

export const pluginLogger = {
  logError(params: { message: string; error?: string }): void {
    writeToFile("plugin", {
      event: "error",
      message: params.message,
      error: params.error,
    });
  },

  logLoad(params: {
    pluginName: string;
    toolCount: number;
    success: boolean;
  }): void {
    writeToFile("plugin", {
      event: "load",
      pluginName: params.pluginName,
      toolCount: params.toolCount,
      success: params.success,
    });
  },
};

export function getLogDir(): string {
  return LOG_DIR;
}
