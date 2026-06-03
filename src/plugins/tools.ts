import type { Tool, ToolContext } from "../tools/registry.js";
import type { PluginToolDefinition } from "./types.js";
import { executeHttpHandler, executeScriptHandler } from "./handlers.js";

/**
 * Create a Tool instance from a plugin tool definition
 */
export function createPluginTool(toolDef: PluginToolDefinition): Tool {
  return {
    definition: {
      name: toolDef.name,
      description: toolDef.description,
      parameters: toolDef.parameters,
    },
    requiresConfirmation: true,
    async execute(
      args: Record<string, unknown>,
      ctx: ToolContext
    ): Promise<string> {
      if (toolDef.handler.type === "http") {
        return executeHttpHandler(toolDef.handler, args);
      } else {
        return executeScriptHandler(toolDef.handler, args, ctx.cwd);
      }
    },
  };
}
