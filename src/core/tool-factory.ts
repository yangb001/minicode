import { resolve } from "node:path";
import type { AgentConfig } from "../utils/config.js";
import { ToolRegistry } from "../tools/registry.js";
import {
  createReadFileTool,
  createWriteFileTool,
  createEditFileTool,
  createListFilesTool,
} from "../tools/filesystem.js";
import { createShellTool } from "../tools/shell.js";
import { createGrepTool, createGlobTool } from "../tools/search.js";
import { createWebSearchTool, TavilySearchProvider } from "../tools/web-search.js";
import { createWebFetchTool } from "../tools/web-fetch.js";
import { createReadImageTool, createFetchImageTool } from "../tools/image.js";
import { createRememberTool, createRecallTool } from "../memory/tools.js";
import type { MemoryStore } from "../memory/store.js";
import { loadPlugins } from "../plugins/loader.js";
import { createPluginTool } from "../plugins/tools.js";
import { logger } from "../utils/logger.js";

/**
 * 创建并配置工具注册中心
 */
export async function createToolRegistry(
  config: AgentConfig,
  memoryStore?: MemoryStore
): Promise<ToolRegistry> {
  const registry = new ToolRegistry();

  // 基础工具
  registry.register(createReadFileTool());
  registry.register(createWriteFileTool());
  registry.register(createEditFileTool());
  registry.register(createListFilesTool());
  registry.register(createShellTool());
  registry.register(createGrepTool());
  registry.register(createGlobTool());

  // Web 工具
  if (config.searchProvider && config.searchProvider !== "none" && config.searchApiKey) {
    const searchProvider = new TavilySearchProvider(config.searchApiKey);
    registry.register(createWebSearchTool(searchProvider));
  }
  registry.register(createWebFetchTool());

  // 图片工具
  registry.register(createReadImageTool());
  registry.register(createFetchImageTool());

  // 记忆工具
  if (memoryStore) {
    registry.register(createRememberTool(memoryStore));
    registry.register(createRecallTool(memoryStore));
  }

  // 插件工具
  if (config.pluginsEnabled !== false) {
    const pluginsDir =
      config.pluginsDir ??
      resolve(
        process.env.HOME ?? process.env.USERPROFILE ?? ".",
        ".minicode",
        "plugins"
      );

    try {
      const plugins = await loadPlugins(pluginsDir);

      for (const plugin of plugins) {
        for (const toolDef of plugin.tools) {
          try {
            registry.register(createPluginTool(toolDef));
          } catch (err) {
            logger.error(
              `Failed to register plugin tool ${toolDef.name}:`,
              err instanceof Error ? err.message : String(err)
            );
          }
        }
      }
    } catch (err) {
      // Plugin loading failure does not affect core functionality
      logger.error(
        "Failed to load plugins:",
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  return registry;
}
