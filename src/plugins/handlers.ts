import { exec } from "node:child_process";
import type { HttpHandler, ScriptHandler } from "./types.js";

const DEFAULT_TIMEOUT = 30000;
const MAX_OUTPUT_LENGTH = 100000; // 100KB output limit

/**
 * Execute an HTTP handler by forwarding the tool call to an HTTP endpoint
 */
export async function executeHttpHandler(
  handler: HttpHandler,
  args: Record<string, unknown>
): Promise<string> {
  const method = handler.method ?? "POST";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...handler.headers,
  };

  // Environment variable substitution for header values
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string" && value.startsWith("$")) {
      const envVar = value.slice(1);
      headers[key] = process.env[envVar] ?? "";
    }
  }

  const fetchOptions: RequestInit = {
    method,
    headers,
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT),
  };

  if (method === "POST") {
    fetchOptions.body = JSON.stringify(args);
  }

  const response = await fetch(handler.url, fetchOptions);

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status}: ${text}`);
  }

  const text = await response.text();
  return truncateOutput(text);
}

/**
 * Execute a script handler by running a local command
 */
export async function executeScriptHandler(
  handler: ScriptHandler,
  args: Record<string, unknown>,
  cwd: string
): Promise<string> {
  const timeout = handler.timeout ?? DEFAULT_TIMEOUT;

  // Pass tool arguments as environment variables
  const env = { ...process.env };
  for (const [key, value] of Object.entries(args)) {
    env[`PLUGIN_${key.toUpperCase()}`] =
      typeof value === "string" ? value : JSON.stringify(value);
  }

  return new Promise<string>((resolve, reject) => {
    const proc = exec(
      handler.command,
      { cwd, timeout, encoding: "utf-8", env },
      (error, stdout, stderr) => {
        if (error && error.killed) {
          reject(new Error(`Script timed out after ${timeout}ms`));
          return;
        }

        const output = [stdout?.trim(), stderr?.trim()]
          .filter(Boolean)
          .join("\n");

        if (error && error.code !== 0) {
          reject(
            new Error(`Script failed (exit code ${error.code}):\n${output}`)
          );
          return;
        }

        resolve(truncateOutput(output || "(no output)"));
      }
    );

    if (!proc) {
      reject(new Error("Failed to start script"));
    }
  });
}

/**
 * Truncate output to prevent excessive memory usage
 */
function truncateOutput(text: string): string {
  if (text.length > MAX_OUTPUT_LENGTH) {
    return (
      text.slice(0, MAX_OUTPUT_LENGTH) +
      `\n\n[Output truncated: ${text.length} bytes total]`
    );
  }
  return text;
}
