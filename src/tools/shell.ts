import { exec } from "node:child_process";
import type { Tool } from "./registry.js";

export function createShellTool(): Tool {
  return {
    definition: {
      name: "shell",
      description: "Execute a shell command and return its output.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            description: "The shell command to execute",
          },
          timeout: {
            type: "number",
            description: "Timeout in milliseconds (default 30000)",
          },
        },
        required: ["command"],
      },
    },
    requiresConfirmation: true,
    async execute(args, ctx) {
      const command = args.command as string | undefined;
      if (!command || !command.trim()) {
        return "Error: The 'command' parameter is required and cannot be empty. Please provide a valid shell command, e.g. {\"command\": \"date\"}. If you cannot determine the command, respond to the user directly instead of calling this tool.";
      }
      const timeout = (args.timeout as number) ?? 30_000;
      // TODO: Add maxBuffer option to exec to prevent OOM on huge command output (default 1MB)

      return new Promise((resolve, reject) => {
        const proc = exec(
          command,
          { cwd: ctx.cwd, timeout, encoding: "utf-8" },
          (error, stdout, stderr) => {
            if (error && error.killed) {
              reject(new Error(`Command timed out after ${timeout}ms`));
              return;
            }
            const output = [
              stdout?.trim(),
              stderr?.trim(),
              error ? `Exit code: ${error.code}` : "",
            ]
              .filter(Boolean)
              .join("\n");
            resolve(output || "(no output)");
          }
        );

        if (!proc) {
          reject(new Error("Failed to start process"));
        }
      });
    },
  };
}
