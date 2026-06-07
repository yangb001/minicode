import { readFile, readdir, stat, open } from "node:fs/promises";
import { resolve, relative, join } from "node:path";
import { safePath } from "./filesystem.js";
import type { Tool } from "./registry.js";

/** Detect binary files by checking for null bytes in the first 8 KB. */
async function isBinaryFile(filePath: string): Promise<boolean> {
  let fh;
  try {
    fh = await open(filePath, "r");
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await fh.read(buffer, 0, 8192, 0);
    await fh.close();
    for (let i = 0; i < bytesRead; i++) {
      if (buffer[i] === 0) return true;
    }
    return false;
  } catch {
    return true; // treat unreadable files as binary to skip them
  }
}

export function createGrepTool(): Tool {
  return {
    definition: {
      name: "grep",
      description:
        "Search for a text pattern in files. Returns matching lines with line numbers and file paths.",
      parameters: {
        type: "object",
        properties: {
          pattern: {
            type: "string",
            description: "The text or regex pattern to search for",
          },
          path: {
            type: "string",
            description:
              "The file or directory to search in (defaults to current directory)",
          },
          include: {
            type: "string",
            description:
              'File extension filter, e.g. "*.ts" or ".ts,.js"',
          },
          max_results: {
            type: "number",
            description: "Maximum number of matching lines to return (default 100)",
          },
        },
        required: ["pattern"],
      },
    },
    async execute(args, ctx) {
      const pattern = args.pattern as string;
      if (!pattern) return "Error: The 'pattern' parameter is required for grep. Example: {\"pattern\": \"function\\\\s+\\\\w+\"}.";
      const userPath = (args.path as string) ?? ".";
      const searchPath = safePath(ctx.cwd, userPath);
      const maxResults = (args.max_results as number) ?? 100;

      let extensions: string[] | undefined;
      if (args.include) {
        extensions = (args.include as string)
          .split(",")
          .map((e) => e.trim())
          .map((e) => (e.startsWith(".") ? e : `.${e}`));
      }

      const regex = new RegExp(pattern, "gi");
      const results: string[] = [];

      const s = await stat(searchPath);
      if (s.isFile()) {
        await searchFile(searchPath, regex, ctx.cwd, results, maxResults);
      } else {
        await searchDir(searchPath, regex, ctx.cwd, extensions, results, maxResults);
      }

      if (results.length === 0) {
        return `No matches found for "${pattern}"`;
      }

      const truncated =
        results.length >= maxResults
          ? `\n... (showing first ${maxResults} results)`
          : "";
      return results.join("\n") + truncated;
    },
  };
}

export function createGlobTool(): Tool {
  return {
    definition: {
      name: "glob",
      description:
        "Find files matching a glob pattern (e.g. **/*.ts, src/**/*.test.js). Returns matching file paths.",
      parameters: {
        type: "object",
        properties: {
          pattern: {
            type: "string",
            description: "The glob pattern to match, e.g. **/*.ts",
          },
          path: {
            type: "string",
            description:
              "The root directory to search in (defaults to current directory)",
          },
          max_results: {
            type: "number",
            description: "Maximum number of results to return (default 200)",
          },
        },
        required: ["pattern"],
      },
    },
    async execute(args, ctx) {
      const pattern = args.pattern as string;
      if (!pattern) return "Error: The 'pattern' parameter is required for glob. Example: {\"pattern\": \"**/*.ts\"}.";
      const userPath = (args.path as string) ?? ".";
      const rootPath = safePath(ctx.cwd, userPath);
      const maxResults = (args.max_results as number) ?? 200;

      const results: string[] = [];
      await globWalk(rootPath, pattern, ctx.cwd, results, maxResults);

      if (results.length === 0) {
        return `No files matched pattern "${pattern}"`;
      }

      const truncated =
        results.length >= maxResults
          ? `\n... (showing first ${maxResults} results)`
          : "";
      return results.join("\n") + truncated;
    },
  };
}

async function searchFile(
  filePath: string,
  regex: RegExp,
  cwd: string,
  results: string[],
  maxResults: number
): Promise<void> {
  if (results.length >= maxResults) return;

  // Skip binary files — they produce garbled output and waste tokens
  if (await isBinaryFile(filePath)) return;

  try {
    const content = await readFile(filePath, "utf-8");
    const lines = content.split("\n");
    const relPath = relative(cwd, filePath);

    for (let i = 0; i < lines.length; i++) {
      if (results.length >= maxResults) break;
      if (regex.test(lines[i])) {
        const line = lines[i].length > 300 ? lines[i].slice(0, 300) + "..." : lines[i];
        results.push(`${relPath}:${i + 1}: ${line}`);
      }
      regex.lastIndex = 0;
    }
  } catch {
    // skip files that cannot be read
  }
}

async function searchDir(
  dirPath: string,
  regex: RegExp,
  cwd: string,
  extensions: string[] | undefined,
  results: string[],
  maxResults: number
): Promise<void> {
  if (results.length >= maxResults) return;

  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (results.length >= maxResults) break;
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;

    const fullPath = join(dirPath, entry.name);

    if (entry.isDirectory()) {
      await searchDir(fullPath, regex, cwd, extensions, results, maxResults);
    } else if (entry.isFile()) {
      if (extensions && !extensions.some((ext) => entry.name.endsWith(ext))) {
        continue;
      }
      await searchFile(fullPath, regex, cwd, results, maxResults);
    }
  }
}

function globToRegex(pattern: string): RegExp {
  let regexStr = "";
  let i = 0;
  // Characters that need escaping in regex (outside of our glob constructs)
  const specialChars = new Set(".+^${}()|[]\\");

  while (i < pattern.length) {
    const ch = pattern[i];

    if (ch === "*" && pattern[i + 1] === "*") {
      if (pattern[i + 2] === "/") {
        regexStr += "(.+/)?";
        i += 3;
      } else {
        regexStr += ".*";
        i += 2;
      }
    } else if (ch === "*") {
      regexStr += "[^/]*";
      i++;
    } else if (ch === "?") {
      regexStr += "[^/]";
      i++;
    } else if (specialChars.has(ch)) {
      regexStr += "\\" + ch;
      i++;
    } else {
      regexStr += ch;
      i++;
    }
  }

  return new RegExp(`^${regexStr}$`);
}

async function globWalk(
  dirPath: string,
  pattern: string,
  cwd: string,
  results: string[],
  maxResults: number
): Promise<void> {
  if (results.length >= maxResults) return;

  const regex = globToRegex(pattern);

  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (results.length >= maxResults) break;
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;

    const fullPath = join(dirPath, entry.name);
    const relPath = relative(cwd, fullPath);
    // Normalise to forward slashes so the regex (built with `/`) matches on
    // every platform, including Windows where relative() uses backslashes.
    const posixPath = relPath.replace(/\\/g, "/");

    if (entry.isDirectory()) {
      await globWalk(fullPath, pattern, cwd, results, maxResults);
    } else if (entry.isFile()) {
      if (regex.test(posixPath) || regex.test(entry.name)) {
        results.push(relPath);
      }
    }
  }
}
