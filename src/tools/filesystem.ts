import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { resolve, relative, isAbsolute } from "node:path";
import type { Tool, ToolContext } from "./registry.js";

const MAX_FILE_READ_SIZE = 1024 * 1024; // 1MB guard

/** Ensure resolved path stays within the allowed root directory. */
export function safePath(cwd: string, userPath: string): string {
  const resolved = resolve(cwd, userPath);
  // Prevent path traversal: resolved path must be cwd itself or inside it
  const rel = relative(cwd, resolved);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(
      `Path "${userPath}" is outside the allowed directory (${cwd})`
    );
  }
  return resolved;
}

export function createReadFileTool(): Tool {
  return {
    definition: {
      name: "read_file",
      description:
        "Read the contents of a file. Returns the file content as text.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "The path to the file to read (relative or absolute)",
          },
        },
        required: ["path"],
      },
    },
    async execute(args, ctx) {
      if (!args.path) return "Error: The 'path' parameter is required for read_file. Example: {\"path\": \"src/index.ts\"}.";
      const filePath = safePath(ctx.cwd, args.path as string);
      const fileStat = await stat(filePath);
      if (fileStat.size > MAX_FILE_READ_SIZE) {
        return `Error: File too large (${(fileStat.size / 1024 / 1024).toFixed(1)}MB). Max readable size is 1MB.`;
      }
      const content = await readFile(filePath, "utf-8");
      return content;
    },
  };
}

export function createWriteFileTool(): Tool {
  return {
    definition: {
      name: "write_file",
      description: "Write content to a file. Creates the file if it doesn't exist.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "The path to the file to write",
          },
          content: {
            type: "string",
            description: "The content to write to the file",
          },
        },
        required: ["path", "content"],
      },
    },
    requiresConfirmation: true,
    async execute(args, ctx) {
      if (!args.path) return "Error: The 'path' parameter is required for write_file. Example: {\"path\": \"output.txt\", \"content\": \"hello\"}.";
      if (args.content === undefined) return "Error: The 'content' parameter is required for write_file.";
      const filePath = safePath(ctx.cwd, args.path as string);
      await writeFile(filePath, args.content as string, "utf-8");
      return `File written: ${relative(ctx.cwd, filePath)}`;
    },
  };
}

export function createEditFileTool(): Tool {
  return {
    definition: {
      name: "edit_file",
      description:
        "Edit a file by replacing exact text. The old_string must match exactly.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "The file path to edit" },
          old_string: {
            type: "string",
            description: "The exact text to find and replace",
          },
          new_string: {
            type: "string",
            description: "The replacement text",
          },
        },
        required: ["path", "old_string", "new_string"],
      },
    },
    requiresConfirmation: true,
    async execute(args, ctx) {
      if (!args.path) return "Error: The 'path' parameter is required for edit_file. Example: {\"path\": \"src/index.ts\", \"old_string\": \"old\", \"new_string\": \"new\"}.";
      if (!args.old_string) return "Error: The 'old_string' parameter is required for edit_file.";
      if (args.new_string === undefined) return "Error: The 'new_string' parameter is required for edit_file.";
      const filePath = safePath(ctx.cwd, args.path as string);
      let content = await readFile(filePath, "utf-8");
      const oldStr = args.old_string as string;
      const newStr = args.new_string as string;

      if (!content.includes(oldStr)) {
        return `Error: old_string not found in ${relative(ctx.cwd, filePath)}`;
      }

      // Replace all occurrences (String.replace with string arg only replaces first)
      content = content.replaceAll(oldStr, newStr);
      await writeFile(filePath, content, "utf-8");
      return `File edited: ${relative(ctx.cwd, filePath)}`;
    },
  };
}

export function createListFilesTool(): Tool {
  return {
    definition: {
      name: "list_files",
      description:
        "List files and directories in a given path. Returns a tree-like listing.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description:
              "The directory path to list (defaults to current directory)",
          },
          max_depth: {
            type: "number",
            description: "Maximum depth to traverse (default 2)",
          },
        },
      },
    },
    async execute(args, ctx) {
      const userPath = (args.path as string) ?? ".";
      const dirPath = safePath(ctx.cwd, userPath);
      const maxDepth = (args.max_depth as number) ?? 2;
      return listDir(dirPath, ctx.cwd, 0, maxDepth);
    },
  };
}

async function listDir(
  dirPath: string,
  cwd: string,
  depth: number,
  maxDepth: number
): Promise<string> {
  if (depth > maxDepth) return "";

  const entries = await readdir(dirPath, { withFileTypes: true });
  const lines: string[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;

    const fullPath = resolve(dirPath, entry.name);
    const relPath = relative(cwd, fullPath);
    const indent = "  ".repeat(depth);

    if (entry.isDirectory()) {
      lines.push(`${indent}${relPath}/`);
      const sub = await listDir(fullPath, cwd, depth + 1, maxDepth);
      if (sub) lines.push(sub);
    } else {
      const s = await stat(fullPath);
      lines.push(`${indent}${relPath} (${formatSize(s.size)})`);
    }
  }

  return lines.join("\n");
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}
