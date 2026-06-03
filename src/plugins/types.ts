/**
 * Plugin manifest - describes a plugin and its tools
 */
export interface PluginManifest {
  name: string;
  version: string;
  description: string;
  tools: PluginToolDefinition[];
}

/**
 * Tool definition within a plugin manifest
 */
export interface PluginToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  handler: HttpHandler | ScriptHandler;
}

/**
 * HTTP Handler - forwards tool calls to an HTTP endpoint
 */
export interface HttpHandler {
  type: "http";
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
}

/**
 * Script Handler - forwards tool calls to a local script
 */
export interface ScriptHandler {
  type: "script";
  command: string;
  timeout?: number;
}
