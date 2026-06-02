#!/usr/bin/env node

import * as readline from "node:readline";
import { writeFile } from "node:fs/promises";
import { readdirSync, statSync, unlinkSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { stdin, stdout, cwd } from "node:process";
import { loadConfig, saveConfig, validateConfig, getConfigKeys } from "../utils/config.js";
import type { AgentConfig } from "../utils/config.js";
import { OpenAIProvider } from "../llm/openai.js";
import { ToolRegistry } from "../tools/registry.js";
import {
  createReadFileTool,
  createWriteFileTool,
  createEditFileTool,
  createListFilesTool,
} from "../tools/filesystem.js";
import { createShellTool } from "../tools/shell.js";
import { createGrepTool, createGlobTool } from "../tools/search.js";
import { Agent } from "../agent/loop.js";
import { buildProjectContext } from "../agent/context.js";
import { color, logger, getLogDir, setLogLevel, LogLevel } from "../utils/logger.js";
import type { Message } from "../llm/types.js";

const VERSION = "0.2.0";

// ── Busy lock ────────────────────────────────────────────────────────────────
// Prevents the REPL from forwarding new lines to the agent while it is still
// processing a previous turn.
let busy = false;

// ── Timestamps for /history grouping ─────────────────────────────────────────
// We record a Date at the start of every user turn so that /history can group
// messages by turn and show when each turn happened.
const turnTimestamps: Date[] = [];

// ── ANSI helpers used only inside the CLI ────────────────────────────────────

function styled(label: string, text: string): string {
  return `${label} ${text}`;
}

// ── Help text ────────────────────────────────────────────────────────────────

const HELP_TEXT = `
${color.bold(`MiniCode v${VERSION}`)} - AI Programming Assistant

${color.bold("Commands:")}
  ${color.cyan("/help")}      Show this help
  ${color.cyan("/clear")}     Clear conversation history
  ${color.cyan("/model")}     Show or switch model
  ${color.cyan("/config")}    Config management (${color.dim("list | get <key> | set <key> <value> | path")})
  ${color.cyan("/stats")}     Show conversation statistics (turns, tokens, time)
  ${color.cyan("/history")}   Show conversation history grouped by turn
  ${color.cyan("/save")}      Save conversation history to a file
  ${color.cyan("/logs")}      Log management (${color.dim("dir | list | tail [type] | clear")})
  ${color.cyan("/doctor")}    Run diagnostics
  ${color.cyan("/quit")}      Exit

${color.dim("Usage:")}
  Type your message and press Enter to chat.
  The agent can read/write files, search code, and run commands.
`;

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  // ── Global error handlers ──────────────────────────────────────────────────
  process.on("uncaughtException", (err) => {
    console.error(color.red("\n[uncaughtException]"), err.message);
    if (process.env["DEBUG"]) console.error(err.stack);
    gracefulExit(1);
  });

  process.on("unhandledRejection", (reason) => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    console.error(color.red("\n[unhandledRejection]"), msg);
    if (process.env["DEBUG"]) console.error(reason);
    gracefulExit(1);
  });

  const args = process.argv.slice(2);

  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP_TEXT);
    return;
  }

  if (args.includes("--version") || args.includes("-v")) {
    console.log(`minicode v${VERSION}`);
    return;
  }

  // --verbose flag: enable DEBUG log level
  const verbose = args.includes("--verbose");

  // Handle config commands
  if (args[0] === "config") {
    await handleConfigSubcommand(args.slice(1));
    return;
  }

  const config = await loadConfig();

  if (verbose) {
    setLogLevel(LogLevel.DEBUG);
    logger.debug("Verbose mode enabled");
    logger.debug("Config:", JSON.stringify({
      ...config,
      apiKey: config.apiKey ? `${config.apiKey.slice(0, 4)}****` : "(empty)",
    }, null, 2));
    logger.debug("Log directory:", getLogDir());
  }

  // Validate configuration
  const configErrors = validateConfig(config);
  if (configErrors.length > 0) {
    console.error(color.red("Configuration errors:"));
    for (const err of configErrors) {
      console.error(color.red(`  - ${err}`));
    }
    console.error(color.dim("\nRun 'minicode /doctor' for full diagnostics."));
    process.exit(1);
  }

  const provider = new OpenAIProvider({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    defaultModel: config.defaultModel,
  });

  const toolRegistry = new ToolRegistry();
  toolRegistry.register(createReadFileTool());
  toolRegistry.register(createWriteFileTool());
  toolRegistry.register(createEditFileTool());
  toolRegistry.register(createListFilesTool());
  toolRegistry.register(createShellTool());
  toolRegistry.register(createGrepTool());
  toolRegistry.register(createGlobTool());

  const projectCtx = await buildProjectContext(cwd());

  let systemPrompt = `You are a helpful AI coding assistant. You can read, write, and edit files, run shell commands, and help with software engineering tasks. Be concise and direct.`;

  if (projectCtx.structure) {
    systemPrompt += `\n\nProject structure:\n${projectCtx.structure}`;
  }
  if (projectCtx.instructions) {
    systemPrompt += `\n\nProject instructions:\n${projectCtx.instructions}`;
  }

  const agent = new Agent({
    provider,
    toolRegistry,
    systemPrompt,
    maxToolRounds: config.maxToolRounds,
    onText: (text) => process.stdout.write(text),
    onToolCallStart: (tc) => {
      let argsPreview = "";
      try {
        const parsed = JSON.parse(tc.arguments) as Record<string, unknown>;
        const parts: string[] = [];
        for (const [key, value] of Object.entries(parsed)) {
          const val = typeof value === "string" ? value : JSON.stringify(value);
          const display = val.length > 60 ? val.slice(0, 60) + "..." : val;
          parts.push(`${key}=${display}`);
        }
        argsPreview = parts.join(", ");
      } catch {
        argsPreview = tc.arguments;
      }
      console.log(`\n${color.yellow("[tool]")} ${color.bold(tc.name)}(${argsPreview})`);
    },
    onToolResult: (_name, result) => {
      const lines = result.split("\n");
      const preview =
        lines.length > 8
          ? lines.slice(0, 8).join("\n") + `\n${color.dim(`... (${lines.length} lines total)`)}`
          : result.length > 500
            ? result.slice(0, 500) + color.dim("...")
            : result;
      console.log(`\n${color.green("[result]")}\n${preview}`);
    },
  });

  const rl = readline.createInterface({
    input: stdin,
    output: stdout,
    prompt: "\n> ",
  });

  console.log(color.bold(`MiniCode v${VERSION}`));
  console.log(`${color.dim("Model:")} ${color.cyan(config.defaultModel)}`);
  if (verbose) {
    console.log(`${color.dim("Logs:")} ${color.cyan(getLogDir())}`);
  }
  console.log(color.dim("Type /help for commands, /quit to exit.\n"));

  rl.prompt();

  rl.on("line", async (line) => {
    const input = line.trim();
    if (!input) {
      rl.prompt();
      return;
    }

    // ── Busy lock ──────────────────────────────────────────────────────────
    if (busy) {
      console.log(color.yellow("\nAgent is still processing. Please wait..."));
      return;
    }

    if (input.startsWith("/")) {
      await handleCommand(input, agent, rl, config, provider);
      return;
    }

    busy = true;
    try {
      // Record turn start time
      turnTimestamps.push(new Date());

      console.log("");
      const toolContext = {
        cwd: cwd(),
        confirm: async (message: string) => {
          return new Promise<boolean>((resolveConfirm) => {
            const confirmRl = readline.createInterface({
              input: stdin,
              output: stdout,
            });
            confirmRl.question(
              `\n${color.yellow("Allow?")} ${message}\n${color.dim("(y/n)")} `,
              (answer) => {
                confirmRl.close();
                resolveConfirm(
                  answer.toLowerCase() === "y" || answer.toLowerCase() === "yes"
                );
              }
            );
          });
        },
      };

      await agent.run(input, toolContext);
    } catch (err) {
      handleError(err);
    } finally {
      busy = false;
    }

    console.log("");
    rl.prompt();
  });

  rl.on("close", () => {
    gracefulExit(0);
  });

  // ── Graceful exit on Ctrl+C / SIGINT ─────────────────────────────────────
  process.on("SIGINT", () => {
    if (busy) {
      console.log(color.yellow("\n\nInterrupting..."));
      // The current agent.run() will finish its current step; the busy flag
      // ensures no new input is forwarded. We just need to reset the prompt.
      busy = false;
      console.log("");
      rl.prompt();
    } else {
      gracefulExit(0);
    }
  });
}

// ── Error classification ─────────────────────────────────────────────────────

function classifyError(err: unknown): { category: string; message: string } {
  if (!(err instanceof Error)) {
    return { category: "Unknown", message: String(err) };
  }

  const msg = err.message;

  // Network errors
  if (
    err.name === "FetchError" ||
    msg.includes("ECONNREFUSED") ||
    msg.includes("ENOTFOUND") ||
    msg.includes("ETIMEDOUT") ||
    msg.includes("ECONNRESET") ||
    msg.includes("fetch failed") ||
    msg.includes("network") ||
    msg.includes("socket hang up")
  ) {
    return { category: "Network", message: msg };
  }

  // API errors (HTTP status codes in message)
  if (
    msg.includes("401") ||
    msg.includes("Unauthorized") ||
    msg.includes("Invalid API key") ||
    msg.includes("authentication")
  ) {
    return { category: "Auth", message: msg };
  }
  if (
    msg.includes("429") ||
    msg.includes("rate limit") ||
    msg.includes("Rate limit")
  ) {
    return { category: "RateLimit", message: msg };
  }
  if (msg.includes("400") || msg.includes("Bad Request")) {
    return { category: "API", message: msg };
  }
  if (msg.includes("500") || msg.includes("502") || msg.includes("503") || msg.includes("504")) {
    return { category: "Server", message: msg };
  }

  // Tool execution errors are usually wrapped with "Error:" prefix from registry
  if (msg.startsWith("Error:") || msg.includes("tool")) {
    return { category: "Tool", message: msg };
  }

  return { category: "Error", message: msg };
}

function handleError(err: unknown): void {
  const { category, message } = classifyError(err);

  switch (category) {
    case "Network":
      console.error(color.red(`\n[Network Error] ${message}`));
      console.error(color.dim("  Check your internet connection and baseUrl configuration."));
      break;
    case "Auth":
      console.error(color.red(`\n[Authentication Error] ${message}`));
      console.error(color.dim("  Verify your API key: 'minicode config set apiKey <key>'"));
      break;
    case "RateLimit":
      console.error(color.yellow(`\n[Rate Limited] ${message}`));
      console.error(color.dim("  Please wait a moment and try again."));
      break;
    case "Server":
      console.error(color.red(`\n[Server Error] ${message}`));
      console.error(color.dim("  The API server encountered an error. Try again later."));
      break;
    case "API":
      console.error(color.red(`\n[API Error] ${message}`));
      break;
    case "Tool":
      console.error(color.red(`\n[Tool Error] ${message}`));
      break;
    default:
      console.error(color.red(`\n[Error] ${message}`));
  }
}

// ── Graceful exit ────────────────────────────────────────────────────────────

function gracefulExit(code: number): void {
  // Clean up any resources here (close connections, flush logs, etc.)
  console.log(color.dim("\nBye!"));
  process.exit(code);
}

// ── Config subcommands ───────────────────────────────────────────────────────

async function handleConfigSubcommand(args: string[]): Promise<void> {
  const subcommand = args[0];

  switch (subcommand) {
    case "set": {
      if (!args[1] || !args[2]) {
        console.error(color.red("Usage: minicode config set <key> <value>"));
        process.exit(1);
      }
      await saveConfig({ [args[1]]: args[2] } as Record<string, string>);
      console.log(color.green(`Set ${args[1]} = ${args[2]}`));
      break;
    }
    case "get": {
      if (!args[1]) {
        console.error(color.red("Usage: minicode config get <key>"));
        process.exit(1);
      }
      const config = await loadConfig();
      const key = args[1] as keyof AgentConfig;
      if (!(key in config)) {
        console.error(color.red(`Unknown config key: "${key}"`));
        console.error(color.dim(`Valid keys: ${getConfigKeys().join(", ")}`));
        process.exit(1);
      }
      const value = config[key];
      // Mask apiKey for security
      if (key === "apiKey" && typeof value === "string" && value.length > 8) {
        console.log(`${key} = ${value.slice(0, 4)}${"*".repeat(value.length - 8)}${value.slice(-4)}`);
      } else {
        console.log(`${key} = ${value}`);
      }
      break;
    }
    case "list": {
      const config = await loadConfig();
      console.log(color.bold("\nCurrent configuration:"));
      for (const key of getConfigKeys()) {
        const value = config[key];
        let display: string;
        if (key === "apiKey" && typeof value === "string" && value.length > 8) {
          display = `${value.slice(0, 4)}${"*".repeat(value.length - 8)}${value.slice(-4)}`;
        } else {
          display = String(value);
        }
        console.log(`  ${color.cyan(key)} = ${display}`);
      }
      console.log(color.dim(`\nConfig path: ${resolve(process.env.HOME ?? process.env.USERPROFILE ?? ".", ".minicode", "config.json")}`));
      break;
    }
    case "path": {
      const { getConfigPath } = await import("../utils/config.js");
      console.log(getConfigPath());
      break;
    }
    default:
      console.error(color.red(`Unknown config subcommand: "${subcommand}"`));
      console.error(color.dim("Valid subcommands: list, get <key>, set <key> <value>, path"));
      process.exit(1);
  }
}

// ── REPL commands ────────────────────────────────────────────────────────────

async function handleCommand(
  input: string,
  agent: Agent,
  rl: readline.Interface,
  config: AgentConfig,
  provider: OpenAIProvider
): Promise<void> {
  const parts = input.split(/\s+/);
  const cmd = parts[0];

  switch (cmd) {
    case "/help":
      console.log(HELP_TEXT);
      break;
    case "/clear":
      agent.clearHistory();
      turnTimestamps.length = 0;
      console.log(color.green("Conversation history cleared."));
      break;
    case "/model": {
      const modelName = parts[1];
      if (modelName) {
        // Switch model at runtime
        provider.setDefaultModel(modelName);
        config.defaultModel = modelName;
        console.log(color.green(`Model switched to: ${color.bold(modelName)}`));
      } else {
        // Show current model
        console.log(`${color.dim("Current model:")} ${color.bold(config.defaultModel)}`);
        console.log(color.dim("Usage: /model <model-name> to switch model"));
        console.log(color.dim("Examples: /model gpt-4o, /model deepseek-chat, /model claude-3-opus"));
      }
      break;
    }
    case "/config":
      await handleConfigSubcommand(parts.slice(1));
      break;
    case "/stats": {
      const stats = agent.getStats();
      const durationSec = (stats.totalDurationMs / 1000).toFixed(1);
      console.log(`\n${color.bold("--- Conversation Statistics ---")}`);
      console.log(`  ${color.dim("Turns:")}            ${color.cyan(String(stats.turnCount))}`);
      console.log(`  ${color.dim("Tool calls:")}       ${color.cyan(String(stats.toolCallCount))}`);
      console.log(`  ${color.dim("Prompt tokens:")}    ${color.cyan(String(stats.totalPromptTokens))}`);
      console.log(`  ${color.dim("Completion tokens:")} ${color.cyan(String(stats.totalCompletionTokens))}`);
      console.log(`  ${color.dim("Total tokens:")}     ${color.cyan(String(stats.totalTokens))}`);
      console.log(`  ${color.dim("Total time:")}       ${color.cyan(durationSec + "s")}`);
      console.log(color.dim("-------------------------------\n"));
      break;
    }
    case "/history": {
      const history = agent.getHistory();
      if (history.length === 0) {
        console.log(color.dim("No conversation history."));
        break;
      }
      console.log(`\n${color.bold("--- Conversation History ---")}`);

      // Group messages by user turns: a "turn" starts with a user message and
      // includes everything up to (but not including) the next user message.
      let turnIndex = 0;
      let inTurn = false;
      for (let i = 0; i < history.length; i++) {
        const msg = history[i];

        if (msg.role === "user") {
          // If this user message is a compression summary, skip grouping
          const content = extractTextContent(msg);
          if (content.startsWith("[Previous conversation context]") ||
              content.startsWith("[Conversation summary:")) {
            console.log(`\n  ${color.dim("--- (earlier context compressed) ---")}`);
            printMessage(i, msg);
            continue;
          }

          turnIndex++;
          inTurn = true;
          const ts = turnTimestamps[turnIndex - 1];
          const tsStr = ts ? `  ${color.dim(ts.toLocaleString())}` : "";
          console.log(`\n  ${color.bold(`Turn ${turnIndex}`)}${tsStr}`);
          printMessage(i, msg);
        } else {
          if (!inTurn) {
            // Messages before the first user message (e.g. system injection)
            printMessage(i, msg);
          } else {
            printMessage(i, msg);
          }
        }
      }
      console.log(color.dim("\n-----------------------------\n"));
      break;
    }
    case "/save": {
      const filePath = parts[1] ?? "conversation.json";
      const absPath = resolve(cwd(), filePath);
      const history = agent.getHistory();
      const saveData = {
        version: VERSION,
        timestamp: new Date().toISOString(),
        stats: agent.getStats(),
        messages: history.map((msg) => ({
          role: msg.role,
          content: extractTextContent(msg),
          ...(msg.name ? { name: msg.name } : {}),
          ...(msg.toolCalls
            ? { toolCalls: msg.toolCalls.map((tc) => ({ name: tc.name, arguments: tc.arguments })) }
            : {}),
        })),
      };
      await writeFile(absPath, JSON.stringify(saveData, null, 2), "utf-8");
      console.log(color.green(`Conversation saved to: ${absPath}`));
      break;
    }
    case "/logs": {
      await handleLogsCommand(parts.slice(1));
      break;
    }
    case "/doctor": {
      await runDiagnostics(config);
      break;
    }
    case "/quit":
    case "/exit":
      gracefulExit(0);
      break;
    default:
      console.log(color.red(`Unknown command: ${cmd}. Type /help for available commands.`));
  }

  rl.prompt();
}

function printMessage(index: number, msg: Message): void {
  const content = extractTextContent(msg);
  const preview =
    content.length > 120 ? content.slice(0, 120) + color.dim("...") : content;
  const roleLabel = msg.role.toUpperCase();

  if (msg.role === "user") {
    console.log(`    ${color.green(roleLabel)}: ${preview}`);
  } else if (msg.role === "assistant") {
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      const toolNames = msg.toolCalls.map((tc) => tc.name).join(", ");
      console.log(`    ${color.blue(roleLabel)}: ${color.dim(`[calls: ${toolNames}]`)} ${preview}`);
    } else {
      console.log(`    ${color.blue(roleLabel)}: ${preview}`);
    }
  } else if (msg.role === "tool") {
    console.log(`    ${color.yellow(roleLabel)}(${msg.name ?? "unknown"}): ${preview}`);
  } else {
    console.log(`    ${color.dim(roleLabel)}: ${preview}`);
  }
}

// ── Logs command ────────────────────────────────────────────────────────────

async function handleLogsCommand(args: string[]): Promise<void> {
  const subcommand = args[0] ?? "dir";
  const logDir = getLogDir();

  switch (subcommand) {
    case "dir": {
      console.log(`${color.dim("Log directory:")} ${color.cyan(logDir)}`);
      if (!existsSync(logDir)) {
        console.log(color.yellow("  (directory does not exist yet)"));
      }
      break;
    }
    case "list": {
      if (!existsSync(logDir)) {
        console.log(color.yellow("Log directory does not exist yet."));
        break;
      }
      const files = readdirSync(logDir)
        .filter((f) => f.endsWith(".log"))
        .sort()
        .reverse();

      if (files.length === 0) {
        console.log(color.dim("No log files found."));
        break;
      }

      console.log(color.bold("\nLog files:"));
      console.log(`  ${color.dim("File".padEnd(35))} ${color.dim("Size".padStart(10))}  ${color.dim("Last Modified")}`);
      console.log(`  ${"─".repeat(35)} ${"─".repeat(10)}  ${"─".repeat(20)}`);
      for (const file of files) {
        const filePath = join(logDir, file);
        const stat = statSync(filePath);
        const size = formatFileSize(stat.size);
        const mtime = stat.mtime.toLocaleString();
        console.log(`  ${file.padEnd(35)} ${size.padStart(10)}  ${mtime}`);
      }
      console.log(color.dim(`\n  Total: ${files.length} file(s)\n`));
      break;
    }
    case "tail": {
      if (!existsSync(logDir)) {
        console.log(color.yellow("Log directory does not exist yet."));
        break;
      }

      const type = args[1]; // optional: api/tool/agent/error
      const count = 10;

      // Find the most recent matching log file
      let files = readdirSync(logDir)
        .filter((f) => f.endsWith(".log"))
        .sort()
        .reverse();

      if (type) {
        files = files.filter((f) => f.startsWith(`${type}-`));
      }

      if (files.length === 0) {
        console.log(color.dim(type ? `No "${type}" log files found.` : "No log files found."));
        break;
      }

      const latestFile = files[0];
      const filePath = join(logDir, latestFile);
      const { readFileSync } = await import("node:fs");
      const content = readFileSync(filePath, "utf-8");
      const lines = content.trim().split("\n").filter(Boolean);
      const tailLines = lines.slice(-count);

      console.log(color.bold(`\n${latestFile} (last ${tailLines.length} of ${lines.length} entries):`));
      for (const line of tailLines) {
        try {
          const entry = JSON.parse(line) as Record<string, unknown>;
          const ts = String(entry["timestamp"] ?? "").slice(11, 19);
          const direction = entry["direction"] ?? entry["event"] ?? "";
          const detail = entry["name"] ?? entry["model"] ?? entry["message"] ?? "";
          console.log(`  ${color.dim(ts)} ${color.cyan(String(direction).padEnd(12))} ${detail}`);
        } catch {
          console.log(`  ${line.slice(0, 120)}`);
        }
      }
      console.log("");
      break;
    }
    case "clear": {
      if (!existsSync(logDir)) {
        console.log(color.yellow("Log directory does not exist yet."));
        break;
      }

      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - 30);

      const files = readdirSync(logDir).filter((f) => f.endsWith(".log"));
      let removed = 0;

      for (const file of files) {
        const filePath = join(logDir, file);
        const stat = statSync(filePath);
        if (stat.mtime < cutoff) {
          unlinkSync(filePath);
          removed++;
        }
      }

      if (removed > 0) {
        console.log(color.green(`Cleaned up ${removed} old log file(s) (older than 30 days).`));
      } else {
        console.log(color.dim("No log files older than 30 days found."));
      }
      break;
    }
    default:
      console.log(color.red(`Unknown logs subcommand: "${subcommand}"`));
      console.log(color.dim("Valid subcommands: dir, list, tail [type], clear"));
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Doctor / Diagnostics ─────────────────────────────────────────────────────

async function runDiagnostics(config: AgentConfig): Promise<void> {
  console.log(color.bold("\n--- Doctor: Diagnostics ---\n"));

  // 1. Node.js version
  const nodeVersion = process.version;
  const major = parseInt(nodeVersion.slice(1), 10);
  if (major >= 18) {
    console.log(`  ${color.green("PASS")}  Node.js version: ${nodeVersion}`);
  } else {
    console.log(`  ${color.red("FAIL")}  Node.js version: ${nodeVersion} (>= 18 required)`);
  }

  // 2. API key
  if (config.apiKey) {
    const masked = config.apiKey.length > 8
      ? `${config.apiKey.slice(0, 4)}${"*".repeat(config.apiKey.length - 8)}${config.apiKey.slice(-4)}`
      : "****";
    console.log(`  ${color.green("PASS")}  API key configured: ${masked}`);
  } else {
    console.log(`  ${color.red("FAIL")}  API key not configured`);
  }

  // 3. Config file
  const { getConfigPath } = await import("../utils/config.js");
  const configPath = getConfigPath();
  try {
    const { readFile } = await import("node:fs/promises");
    await readFile(configPath, "utf-8");
    console.log(`  ${color.green("PASS")}  Config file exists: ${configPath}`);
  } catch {
    console.log(`  ${color.yellow("WARN")}  Config file not found: ${configPath}`);
    console.log(color.dim("         Will use defaults and environment variables."));
  }

  // 4. Configuration validation
  const errors = validateConfig(config);
  if (errors.length === 0) {
    console.log(`  ${color.green("PASS")}  Configuration is valid`);
  } else {
    for (const err of errors) {
      console.log(`  ${color.red("FAIL")}  ${err}`);
    }
  }

  // 5. Base URL reachability
  console.log(`\n  ${color.dim("Testing API connectivity...")}`);
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    const testUrl = config.baseUrl.replace(/\/+$/, "") + "/models";
    const resp = await fetch(testUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (resp.status === 401 || resp.status === 403) {
      console.log(`  ${color.yellow("WARN")}  API reachable but authentication failed (HTTP ${resp.status})`);
      console.log(color.dim("         Check your API key."));
    } else if (resp.status < 500) {
      console.log(`  ${color.green("PASS")}  API reachable (HTTP ${resp.status})`);
    } else {
      console.log(`  ${color.red("FAIL")}  API returned server error (HTTP ${resp.status})`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`  ${color.red("FAIL")}  Cannot reach API: ${msg}`);
  }

  // 6. Log directory checks
  const logDir = getLogDir();
  if (existsSync(logDir)) {
    console.log(`  ${color.green("PASS")}  Log directory exists: ${logDir}`);

    // Check disk space (Windows-compatible via statSync)
    try {
      const files = readdirSync(logDir).filter((f) => f.endsWith(".log"));
      let totalSize = 0;
      for (const file of files) {
        totalSize += statSync(join(logDir, file)).size;
      }
      console.log(`  ${color.green("PASS")}  Log directory total size: ${formatFileSize(totalSize)} (${files.length} files)`);
    } catch {
      console.log(`  ${color.yellow("WARN")}  Could not read log directory`);
    }

    // Today's log files
    const today = new Date().toISOString().slice(0, 10);
    try {
      const todayFiles = readdirSync(logDir)
        .filter((f) => f.endsWith(".log") && f.includes(today));
      let todaySize = 0;
      for (const file of todayFiles) {
        todaySize += statSync(join(logDir, file)).size;
      }
      if (todayFiles.length > 0) {
        console.log(`  ${color.green("PASS")}  Today's logs: ${todayFiles.length} file(s), ${formatFileSize(todaySize)}`);
      } else {
        console.log(`  ${color.dim("INFO")}  No log files for today (${today})`);
      }
    } catch {
      // ignore
    }
  } else {
    console.log(`  ${color.yellow("WARN")}  Log directory does not exist: ${logDir}`);
    console.log(color.dim("         It will be created automatically on first log write."));
  }

  // 7. Environment variable overrides
  const envVars = ["MINICODE_API_KEY", "MINICODE_BASE_URL", "MINICODE_MODEL"];
  const activeEnvVars = envVars.filter((v) => process.env[v]);
  if (activeEnvVars.length > 0) {
    console.log(`\n  ${color.dim("Active environment variable overrides:")}`);
    for (const v of activeEnvVars) {
      const val = process.env[v]!;
      const display = v.includes("KEY") && val.length > 8
        ? `${val.slice(0, 4)}${"*".repeat(val.length - 8)}${val.slice(-4)}`
        : val;
      console.log(`    ${color.cyan(v)} = ${display}`);
    }
  }

  console.log(color.dim("\n-----------------------------\n"));
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function extractTextContent(msg: Message): string {
  if (typeof msg.content === "string") {
    return msg.content;
  }
  return msg.content
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("");
}

main().catch((err) => {
  console.error(color.red("Fatal error:"), err);
  process.exit(1);
});
