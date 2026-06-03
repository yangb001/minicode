import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import type { PluginManifest } from "./types.js";
import { pluginLogger } from "../utils/logger.js";

/**
 * Load all plugin manifests from a plugins directory
 */
export async function loadPlugins(
  pluginsDir: string
): Promise<PluginManifest[]> {
  const plugins: PluginManifest[] = [];

  if (!existsSync(pluginsDir)) {
    return plugins;
  }

  try {
    const entries = await readdir(pluginsDir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }

      try {
        const filePath = resolve(pluginsDir, entry.name);
        const content = await readFile(filePath, "utf-8");
        const manifest = JSON.parse(content) as PluginManifest;

        if (validateManifest(manifest)) {
          plugins.push(manifest);
        } else {
          pluginLogger.logError({
            message: `Invalid plugin manifest: ${entry.name}`,
          });
        }
      } catch (err) {
        pluginLogger.logError({
          message: `Failed to load plugin: ${entry.name}`,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } catch (err) {
    pluginLogger.logError({
      message: `Failed to read plugins directory: ${pluginsDir}`,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return plugins;
}

/**
 * Validate plugin manifest structure
 */
function validateManifest(manifest: unknown): manifest is PluginManifest {
  if (typeof manifest !== "object" || manifest === null) return false;

  const m = manifest as Record<string, unknown>;
  if (typeof m.name !== "string" || !m.name) return false;
  if (typeof m.version !== "string" || !m.version) return false;
  if (typeof m.description !== "string") return false;
  if (!Array.isArray(m.tools)) return false;

  for (const tool of m.tools) {
    if (typeof tool !== "object" || tool === null) return false;
    const t = tool as Record<string, unknown>;
    if (typeof t.name !== "string" || !t.name) return false;
    if (typeof t.description !== "string") return false;
    if (typeof t.parameters !== "object" || t.parameters === null) return false;
    if (typeof t.handler !== "object" || t.handler === null) return false;

    const handler = t.handler as Record<string, unknown>;
    if (handler.type === "http") {
      if (typeof handler.url !== "string") return false;
    } else if (handler.type === "script") {
      if (typeof handler.command !== "string") return false;
    } else {
      return false;
    }
  }

  return true;
}
