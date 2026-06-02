import type { ToolDefinition, ToolResult } from "../llm/types.js";
import { toolLogger } from "../utils/logger.js";

export interface ToolContext {
  cwd: string;
  confirm: (message: string) => Promise<boolean>;
}

export interface Tool {
  definition: ToolDefinition;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
  requiresConfirmation?: boolean;
}

function parseArgs(json: string): Record<string, unknown> {
  if (!json || !json.trim()) return {};
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export class ToolRegistry {
  private tools = new Map<string, Tool>();

  register(tool: Tool): void {
    this.tools.set(tool.definition.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  getDefinitions(): ToolDefinition[] {
    return Array.from(this.tools.values()).map((t) => t.definition);
  }

  async execute(
    name: string,
    argsJson: string,
    ctx: ToolContext
  ): Promise<ToolResult> {
    const tool = this.tools.get(name);
    if (!tool) {
      return {
        toolCallId: "",
        name,
        content: `Error: Unknown tool "${name}"`,
        isError: true,
      };
    }

    const startTime = Date.now();
    try {
      const args = parseArgs(argsJson);

      if (tool.requiresConfirmation) {
        // Build a rich summary showing all tool parameters
        const paramParts: string[] = [];
        for (const [key, value] of Object.entries(args)) {
          const strVal = typeof value === "string" ? value : JSON.stringify(value);
          const truncated = strVal.length > 120 ? strVal.slice(0, 120) + "..." : strVal;
          paramParts.push(`  ${key}: ${truncated}`);
        }
        const paramBlock = paramParts.length > 0 ? "\n" + paramParts.join("\n") : " (no parameters)";
        const summary = `[tool: ${name}]${paramBlock}`;
        const confirmed = await ctx.confirm(summary);
        if (!confirmed) {
          toolLogger.logCall({ name, args, confirmed: false });
          toolLogger.logResult({
            name,
            result: "User denied permission to execute this tool.",
            isError: true,
            durationMs: Date.now() - startTime,
          });
          return {
            toolCallId: "",
            name,
            content: "User denied permission to execute this tool.",
            isError: true,
          };
        }
      }

      toolLogger.logCall({ name, args, confirmed: true });
      const result = await tool.execute(args, ctx);
      toolLogger.logResult({
        name,
        result,
        isError: false,
        durationMs: Date.now() - startTime,
      });
      return { toolCallId: "", name, content: result };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toolLogger.logResult({
        name,
        result: `Error: ${message}`,
        isError: true,
        durationMs: Date.now() - startTime,
      });
      return { toolCallId: "", name, content: `Error: ${message}`, isError: true };
    }
  }
}
