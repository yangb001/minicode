import { readFile, readdir } from "node:fs/promises";
import { resolve, relative } from "node:path";
import type { SystemPromptConfig } from "../utils/config.js";

export interface PromptBuilderConfig {
  cwd: string;
  systemPrompt?: SystemPromptConfig;
}

const DEFAULT_BASE_PROMPT =
  `You are a helpful AI coding assistant. You can read, write, and edit files, run shell commands, and help with software engineering tasks. Be concise and direct.

IMPORTANT RULES:
- When calling a tool, you MUST provide all required parameters with valid values.
- If a user's request does not require any tool (e.g. general questions, date/time, math, conversation), respond directly with text. Do NOT call tools unnecessarily.
- If a tool call fails, do NOT retry with the same empty/invalid parameters. Either fix the parameters or respond to the user directly.
- Never call a tool with empty or missing required parameters.`;

const DEFAULT_INSTRUCTION_FILES = [
  "AGENT.md",
  "CLAUDE.md",
  ".agent-instructions.md",
];

const DEFAULT_PROJECT_STRUCTURE_DEPTH = 2;

const SKIP_DIRS = [".", "node_modules", "dist", "build", "__pycache__"];

export class PromptBuilder {
  private config: PromptBuilderConfig;

  constructor(config: PromptBuilderConfig) {
    this.config = config;
  }

  async build(): Promise<string> {
    const parts: string[] = [];

    // 1. Base prompt
    parts.push(this.getBasePrompt());

    // 1.5. Current date/time context
    parts.push(this.getCurrentDateTimeContext());

    // 2. Project structure (optional)
    if (this.shouldIncludeProjectStructure()) {
      let structure = await this.getProjectStructure();
      if (structure) {
        structure = this.truncateStructure(structure);
        parts.push(`Project structure:\n${structure}`);
      }
    }

    // 3. Project instructions (optional)
    if (this.shouldIncludeInstructions()) {
      const instructions = await this.loadInstructions();
      if (instructions) {
        parts.push(`Project instructions:\n${instructions}`);
      }
    }

    // 4. Extra instructions
    const extra = this.getExtraInstructions();
    if (extra) {
      parts.push(extra);
    }

    return parts.join("\n\n");
  }

  private getBasePrompt(): string {
    return this.config.systemPrompt?.basePrompt ?? DEFAULT_BASE_PROMPT;
  }

  private getCurrentDateTimeContext(): string {
    const now = new Date();
    const dateStr = now.toLocaleDateString("zh-CN", {
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "long",
    });
    const timeStr = now.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    return `Current date and time: ${dateStr} ${timeStr}`;
  }

  private shouldIncludeProjectStructure(): boolean {
    return this.config.systemPrompt?.includeProjectStructure ?? true;
  }

  private getProjectStructureDepth(): number {
    return this.config.systemPrompt?.projectStructureDepth ?? DEFAULT_PROJECT_STRUCTURE_DEPTH;
  }

  private shouldIncludeInstructions(): boolean {
    return this.config.systemPrompt?.includeInstructions ?? true;
  }

  private getInstructionFiles(): string[] {
    return this.config.systemPrompt?.instructionFiles ?? DEFAULT_INSTRUCTION_FILES;
  }

  private getExtraInstructions(): string | undefined {
    return this.config.systemPrompt?.extraInstructions;
  }

  /**
   * 截断项目结构字符串，按行保留完整性
   */
  private truncateStructure(structure: string): string {
    const maxLength = this.config.systemPrompt?.maxStructureLength ?? 5000;

    if (structure.length <= maxLength) {
      return structure;
    }

    // 按行截断，保留完整行
    const lines = structure.split("\n");
    let result = "";
    for (const line of lines) {
      if ((result + line).length > maxLength) break;
      result += line + "\n";
    }

    return result.trim() + "\n... (truncated)";
  }

  private async getProjectStructure(): Promise<string> {
    const depth = this.getProjectStructureDepth();
    const result = await scanDirectory(this.config.cwd, 0, depth);
    return result;
  }

  private async loadInstructions(): Promise<string | null> {
    const files = this.getInstructionFiles();
    for (const name of files) {
      try {
        const content = await readFile(resolve(this.config.cwd, name), "utf-8");
        return content.trim();
      } catch {
        // file doesn't exist, try next
      }
    }
    return null;
  }
}

async function scanDirectory(
  dir: string,
  currentDepth: number,
  maxDepth: number
): Promise<string> {
  if (currentDepth > maxDepth) return "";

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    // directory not readable
    return "";
  }

  const lines: string[] = [];
  const indent = "  ".repeat(currentDepth);

  for (const entry of entries) {
    if (SKIP_DIRS.includes(entry.name)) continue;

    const fullPath = resolve(dir, entry.name);
    const relPath = relative(dir, fullPath);

    if (entry.isDirectory()) {
      lines.push(`${indent}${relPath}/`);
      const sub = await scanDirectory(fullPath, currentDepth + 1, maxDepth);
      if (sub) lines.push(sub);
    } else {
      lines.push(`${indent}${relPath}`);
    }
  }

  return lines.join("\n");
}

export async function buildSystemPrompt(
  cwd: string,
  config?: SystemPromptConfig
): Promise<string> {
  const builder = new PromptBuilder({ cwd, systemPrompt: config });
  return builder.build();
}
