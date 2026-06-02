import { readFile, readdir, stat } from "node:fs/promises";
import { resolve, relative } from "node:path";
import type { Message } from "../llm/types.js";

export interface ProjectContext {
  structure: string;
  instructions: string | null;
}

export async function buildProjectContext(
  cwd: string
): Promise<ProjectContext> {
  const structure = await getProjectStructure(cwd, 0, 2);
  const instructions = await loadInstructions(cwd);
  return { structure, instructions };
}

const DEFAULT_COMPRESS_THRESHOLD = 200; // ~100 turns of conversation
const DEFAULT_RECENT_COUNT = 20; // Keep last ~10 turns

/**
 * Compress conversation history when message count exceeds the threshold.
 * Keeps system prompt and the most recent messages intact,
 * summarises early messages into a single context message.
 */
export function compressHistory(
  messages: Message[],
  threshold: number = DEFAULT_COMPRESS_THRESHOLD,
  recentCount: number = DEFAULT_RECENT_COUNT
): Message[] {
  if (messages.length <= threshold) {
    return messages;
  }

  // Separate system messages from the rest
  const systemMessages: Message[] = [];
  const nonSystemMessages: Message[] = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      systemMessages.push(msg);
    } else {
      nonSystemMessages.push(msg);
    }
  }

  // Not enough non-system messages to compress
  if (nonSystemMessages.length <= recentCount) {
    return messages;
  }

  const earlyMessages = nonSystemMessages.slice(
    0,
    nonSystemMessages.length - recentCount
  );
  const recentMessages = nonSystemMessages.slice(
    nonSystemMessages.length - recentCount
  );

  // Build a summary of the early conversation.
  // Skip tool messages — their structured output should not be summarised
  // into prose as that loses important information.
  const summaryParts: string[] = [];
  let userCount = 0;
  let assistantCount = 0;

  for (const msg of earlyMessages) {
    if (msg.role === "tool") continue;

    const content =
      typeof msg.content === "string"
        ? msg.content
        : msg.content
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join("");

    if (msg.role === "user") {
      userCount++;
      const preview =
        content.length > 120 ? content.slice(0, 120) + "..." : content;
      summaryParts.push(`User: ${preview}`);
    } else if (msg.role === "assistant") {
      assistantCount++;
      const preview =
        content.length > 120 ? content.slice(0, 120) + "..." : content;
      summaryParts.push(`Assistant: ${preview}`);
    }
  }

  const summary =
    `[Conversation summary: ${userCount} user messages, ` +
    `${assistantCount} assistant messages]\n\n` +
    summaryParts.join("\n");

  const summaryMessage: Message = {
    role: "user",
    content: `[Previous conversation context]\n${summary}`,
  };

  return [...systemMessages, summaryMessage, ...recentMessages];
}

async function getProjectStructure(
  dir: string,
  depth: number,
  maxDepth: number
): Promise<string> {
  if (depth > maxDepth) return "";

  const entries = await readdir(dir, { withFileTypes: true });
  const lines: string[] = [];
  const indent = "  ".repeat(depth);

  for (const entry of entries) {
    if (
      entry.name.startsWith(".") ||
      entry.name === "node_modules" ||
      entry.name === "dist"
    )
      continue;

    const fullPath = resolve(dir, entry.name);
    const relPath = relative(dir, fullPath);

    if (entry.isDirectory()) {
      lines.push(`${indent}${relPath}/`);
      const sub = await getProjectStructure(fullPath, depth + 1, maxDepth);
      if (sub) lines.push(sub);
    } else {
      lines.push(`${indent}${relPath}`);
    }
  }

  return lines.join("\n");
}

async function loadInstructions(cwd: string): Promise<string | null> {
  for (const name of ["AGENT.md", "CLAUDE.md", ".agent-instructions.md"]) {
    try {
      const content = await readFile(resolve(cwd, name), "utf-8");
      return content.trim();
    } catch {
      // file doesn't exist, try next
    }
  }
  return null;
}
