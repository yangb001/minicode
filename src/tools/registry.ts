import type { ToolDefinition, ToolResult } from "../llm/types.js";
import { toolLogger } from "../utils/logger.js";

/**
 * 权限模式
 * - auto: 所有工具自动执行，不弹出确认
 * - confirm: 需要确认的工具弹出确认（默认行为）
 * - restricted: 只允许只读工具
 */
export type PermissionMode = "auto" | "confirm" | "restricted";

/**
 * 受限模式下的白名单工具
 */
export const READONLY_TOOLS = new Set([
  "read_file",
  "list_files",
  "grep",
  "glob",
  "search_web",
  "fetch_webpage",
  "read_image",
  "fetch_image",
]);

export interface ToolContext {
  cwd: string;
  confirm: (message: string) => Promise<boolean>;
  permissionMode?: PermissionMode;
  maxResultLength?: number;  // 工具结果最大长度（字符数），超过则截断
}

export interface Tool {
  definition: ToolDefinition;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
  requiresConfirmation?: boolean;
}

function parseArgs(json: string): Record<string, unknown> {
  if (!json || !json.trim()) return {};
  try {
    const parsed = JSON.parse(json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Arguments must be a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new Error(`Invalid tool arguments: ${json.slice(0, 200)}. Error: ${err instanceof Error ? err.message : String(err)}`);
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

    // 受限模式检查
    if (ctx.permissionMode === "restricted" && !READONLY_TOOLS.has(name)) {
      return {
        toolCallId: "",
        name,
        content: `Error: Tool "${name}" is not allowed in restricted mode. Only read-only tools are permitted.`,
        isError: true,
      };
    }

    const startTime = Date.now();
    try {
      let args: Record<string, unknown>;
      try {
        args = parseArgs(argsJson);
      } catch (err) {
        return {
          toolCallId: "",
          name,
          content: `Error: ${(err instanceof Error ? err.message : String(err))}. The tool arguments must be a valid JSON object.`,
          isError: true,
        };
      }

      // 确认逻辑：auto 模式跳过确认，confirm 模式检查 requiresConfirmation
      if (ctx.permissionMode === "confirm" && tool.requiresConfirmation) {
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

      // 验证必填参数
      const required = (tool.definition.parameters as Record<string, unknown>).required as string[] | undefined;
      if (required) {
        for (const param of required) {
          const value = args[param];
          if (value === undefined || value === null || value === "") {
            return {
              toolCallId: "",
              name,
              content: `Error: Missing required parameter '${param}' for tool '${name}'. Provided arguments: ${argsJson || "(empty)"}. Please include all required parameters with valid values.`,
              isError: true,
            };
          }
        }
      }

      // 验证参数类型
      const properties = (tool.definition.parameters as Record<string, unknown>).properties as Record<string, Record<string, unknown>> | undefined;
      if (properties) {
        for (const [key, value] of Object.entries(args)) {
          const propSchema = properties[key];
          if (!propSchema) continue;
          const expectedType = propSchema.type as string | undefined;
          if (expectedType === "string" && typeof value !== "string") {
            return {
              toolCallId: "",
              name,
              content: `Error: Parameter '${key}' for tool '${name}' must be a string, but got ${typeof value}. Provided arguments: ${argsJson || "(empty)"}.`,
              isError: true,
            };
          }
        }
      }

      toolLogger.logCall({ name, args, confirmed: true });
      let result = await tool.execute(args, ctx);

      // 截断过长的结果
      if (ctx.maxResultLength && result.length > ctx.maxResultLength) {
        result = result.slice(0, ctx.maxResultLength) + "\n\n[Result truncated...]";
      }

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
