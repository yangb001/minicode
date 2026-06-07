import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, sep } from "node:path";
import { tmpdir } from "node:os";
import { ToolRegistry } from "../tools/registry.js";
import type { Tool, ToolContext } from "../tools/registry.js";

/** Normalize path separators for cross-platform test assertions. */
function p(path: string): string {
  return path.replace(/\//g, sep);
}

// Helper to create a mock ToolContext
function mockCtx(overrides?: Partial<ToolContext>): ToolContext {
  return {
    cwd: "/tmp",
    permissionMode: "confirm",
    confirm: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

// Helper to create a simple mock tool
function mockTool(
  name: string,
  result: string = "ok",
  opts?: Partial<Tool>
): Tool {
  return {
    definition: {
      name,
      description: `Mock tool: ${name}`,
      parameters: { type: "object", properties: {} },
    },
    execute: vi.fn().mockResolvedValue(result),
    ...opts,
  };
}

// ---------------------------------------------------------------------------
// ToolRegistry
// ---------------------------------------------------------------------------
describe("ToolRegistry", () => {
  let registry: ToolRegistry;

  beforeEach(() => {
    registry = new ToolRegistry();
  });

  it("registers and retrieves a tool by name", () => {
    const tool = mockTool("alpha");
    registry.register(tool);
    expect(registry.get("alpha")).toBe(tool);
  });

  it("returns undefined for unknown tool", () => {
    expect(registry.get("nonexistent")).toBeUndefined();
  });

  it("getDefinitions returns all registered definitions", () => {
    registry.register(mockTool("a"));
    registry.register(mockTool("b"));
    const defs = registry.getDefinitions();
    expect(defs).toHaveLength(2);
    expect(defs.map((d) => d.name).sort()).toEqual(["a", "b"]);
  });

  it("overwrites tool with same name", () => {
    const first = mockTool("x", "first");
    const second = mockTool("x", "second");
    registry.register(first);
    registry.register(second);
    expect(registry.get("x")).toBe(second);
  });

  // ---------------------------------------------------------------------------
  // execute
  // ---------------------------------------------------------------------------
  describe("execute", () => {
    it("executes tool and returns result", async () => {
      const tool = mockTool("echo", "hello");
      registry.register(tool);
      const result = await registry.execute(
        "echo",
        '{"msg":"hi"}',
        mockCtx()
      );
      expect(result.isError).toBeFalsy();
      expect(result.content).toBe("hello");
      expect(tool.execute).toHaveBeenCalledWith({ msg: "hi" }, expect.any(Object));
    });

    it("returns error for unknown tool", async () => {
      const result = await registry.execute(
        "ghost",
        "{}",
        mockCtx()
      );
      expect(result.isError).toBe(true);
      expect(result.content).toContain("Unknown tool");
    });

    it("returns error for invalid JSON arguments", async () => {
      registry.register(mockTool("t"));
      const result = await registry.execute("t", "NOT JSON!!!", mockCtx());
      expect(result.isError).toBe(true);
      expect(result.content).toContain("Invalid tool arguments");
    });

    it("asks for confirmation when requiresConfirmation is true", async () => {
      const confirm = vi.fn().mockResolvedValue(true);
      const tool = mockTool("dangerous", "done", { requiresConfirmation: true });
      registry.register(tool);

      await registry.execute("dangerous", '{"x":1}', mockCtx({ confirm }));
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("returns error when user denies confirmation", async () => {
      const confirm = vi.fn().mockResolvedValue(false);
      const tool = mockTool("dangerous", "done", { requiresConfirmation: true });
      registry.register(tool);

      const result = await registry.execute(
        "dangerous",
        '{"x":1}',
        mockCtx({ confirm })
      );
      expect(result.isError).toBe(true);
      expect(result.content).toContain("denied");
      expect(tool.execute).not.toHaveBeenCalled();
    });

    it("skips confirmation when requiresConfirmation is false/undefined", async () => {
      const confirm = vi.fn();
      const tool = mockTool("safe", "ok");
      registry.register(tool);

      await registry.execute("safe", "{}", mockCtx({ confirm }));
      expect(confirm).not.toHaveBeenCalled();
    });

    it("catches exceptions from tool.execute and returns error", async () => {
      const tool = mockTool("boom");
      (tool.execute as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error("kaboom")
      );
      registry.register(tool);

      const result = await registry.execute("boom", "{}", mockCtx());
      expect(result.isError).toBe(true);
      expect(result.content).toContain("kaboom");
    });

    it("returns error for missing required parameters without calling execute", async () => {
      const { createShellTool } = await import("../tools/shell.js");
      const registry = new ToolRegistry();
      registry.register(createShellTool());
      const ctx = mockCtx({ cwd: process.cwd() });

      // 空参数
      const result = await registry.execute("shell", "{}", ctx);
      expect(result.isError).toBe(true);
      expect(result.content).toContain("Missing required parameter");
      expect(result.content).toContain("command");
    });

    it("handles non-Error thrown values", async () => {
      const tool = mockTool("str-throw");
      (tool.execute as ReturnType<typeof vi.fn>).mockRejectedValue("string err");
      registry.register(tool);

      const result = await registry.execute("str-throw", "{}", mockCtx());
      expect(result.isError).toBe(true);
      expect(result.content).toContain("string err");
    });
  });
});

// ---------------------------------------------------------------------------
// Filesystem tools (unit-level, using real fs with tmp dirs)
// ---------------------------------------------------------------------------
// NOTE: Full filesystem tool tests require a temp directory and are integration-
// level. We test the safePath guard here conceptually; the actual filesystem
// tools are covered by the integration-style tests below.
// ---------------------------------------------------------------------------
describe("filesystem safePath guard", () => {
  // We import the module to verify the safePath helper is used.
  // The safePath function is not exported, so we test it indirectly via tool execution.
  it("read_file rejects path traversal", async () => {
    // Dynamically import to avoid top-level side effects
    const { createReadFileTool } = await import("../tools/filesystem.js");
    const tool = createReadFileTool();
    const ctx = mockCtx({ cwd: "/tmp/sandbox" });

    // Attempt path traversal
    await expect(
      tool.execute({ path: "../../etc/passwd" }, ctx)
    ).rejects.toThrow(/outside the allowed directory/);
  });

  it("write_file rejects path traversal", async () => {
    const { createWriteFileTool } = await import("../tools/filesystem.js");
    const tool = createWriteFileTool();
    const ctx = mockCtx({ cwd: "/tmp/sandbox" });

    await expect(
      tool.execute({ path: "../../../etc/evil", content: "bad" }, ctx)
    ).rejects.toThrow(/outside the allowed directory/);
  });
});

// ---------------------------------------------------------------------------
// Shell tool
// ---------------------------------------------------------------------------
describe("createShellTool", () => {
  it("executes a simple command and returns output", async () => {
    const { createShellTool } = await import("../tools/shell.js");
    const tool = createShellTool();
    const ctx = mockCtx({ cwd: process.cwd() });

    const result = await tool.execute({ command: "echo hello" }, ctx);
    expect(result).toContain("hello");
  });

  it("captures stderr", async () => {
    const { createShellTool } = await import("../tools/shell.js");
    const tool = createShellTool();
    const ctx = mockCtx({ cwd: process.cwd() });

    // node -e with console.error writes to stderr
    const result = await tool.execute(
      { command: 'node -e "console.error(\'err-msg\')"' },
      ctx
    );
    expect(result).toContain("err-msg");
  });

  it("reports non-zero exit code", async () => {
    const { createShellTool } = await import("../tools/shell.js");
    const tool = createShellTool();
    const ctx = mockCtx({ cwd: process.cwd() });

    const result = await tool.execute(
      { command: "node -e \"process.exit(42)\"" },
      ctx
    );
    expect(result).toContain("Exit code");
  });

  it("returns error when no command is provided", async () => {
    const { createShellTool } = await import("../tools/shell.js");
    const tool = createShellTool();
    const ctx = mockCtx({ cwd: process.cwd() });

    const result = await tool.execute({}, ctx);
    expect(result).toContain("Error");
    expect(result).toContain("'command' parameter is required");
  });

  it("returns (no output) for commands with no output", async () => {
    const { createShellTool } = await import("../tools/shell.js");
    const tool = createShellTool();
    const ctx = mockCtx({ cwd: process.cwd() });

    const result = await tool.execute({ command: "true" }, ctx);
    expect(result).toBe("(no output)");
  });
});

// ---------------------------------------------------------------------------
// Grep tool
// ---------------------------------------------------------------------------
describe("createGrepTool", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `grep-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    writeFileSync(join(tmpDir, "a.ts"), "const foo = 1;\nconst bar = 2;\nexport { foo };");
    writeFileSync(join(tmpDir, "b.js"), "var foo = 3;\nvar baz = 4;");
    mkdirSync(join(tmpDir, "sub"));
    writeFileSync(join(tmpDir, "sub", "c.ts"), "const foo = 5;");
  });

  afterEach(() => {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("searches for pattern in files", async () => {
    const { createGrepTool } = await import("../tools/search.js");
    const tool = createGrepTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "foo" }, ctx);
    expect(result).toContain("foo");
    expect(result).toContain("a.ts:");
    expect(result).toContain("b.js:");
  });

  it("respects include extension filter", async () => {
    const { createGrepTool } = await import("../tools/search.js");
    const tool = createGrepTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "foo", include: ".ts" }, ctx);
    expect(result).toContain("a.ts:");
    expect(result).toContain(p("sub/c.ts:"));
    expect(result).not.toContain("b.js:");
  });

  it("returns no-match message when pattern not found", async () => {
    const { createGrepTool } = await import("../tools/search.js");
    const tool = createGrepTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "zzzzz_nonexistent" }, ctx);
    expect(result).toContain("No matches found");
  });

  it("limits results by max_results", async () => {
    const { createGrepTool } = await import("../tools/search.js");
    const tool = createGrepTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "foo", max_results: 2 }, ctx);
    const lines = result.split("\n").filter((l: string) => l.includes("foo"));
    expect(lines.length).toBeLessThanOrEqual(2);
  });

  it("searches a single file path", async () => {
    const { createGrepTool } = await import("../tools/search.js");
    const tool = createGrepTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "foo", path: "a.ts" }, ctx);
    expect(result).toContain("a.ts:");
    expect(result).not.toContain("b.js:");
  });

  it("returns error when no pattern provided", async () => {
    const { createGrepTool } = await import("../tools/search.js");
    const tool = createGrepTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({}, ctx);
    expect(result).toContain("Error");
  });

  it("rejects path traversal via safePath", async () => {
    const { createGrepTool } = await import("../tools/search.js");
    const tool = createGrepTool();
    const ctx = mockCtx({ cwd: tmpDir });

    await expect(
      tool.execute({ pattern: "foo", path: "../../etc" }, ctx)
    ).rejects.toThrow(/outside the allowed directory/);
  });

  it("handles regex patterns", async () => {
    const { createGrepTool } = await import("../tools/search.js");
    const tool = createGrepTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "const \\w+ =" }, ctx);
    expect(result).toContain("a.ts:");
    expect(result).toContain(p("sub/c.ts:"));
  });
});

// ---------------------------------------------------------------------------
// Glob tool
// ---------------------------------------------------------------------------
describe("createGlobTool", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `glob-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    writeFileSync(join(tmpDir, "a.ts"), "");
    writeFileSync(join(tmpDir, "b.js"), "");
    mkdirSync(join(tmpDir, "sub"));
    writeFileSync(join(tmpDir, "sub", "c.ts"), "");
    writeFileSync(join(tmpDir, "sub", "d.tsx"), "");
  });

  afterEach(() => {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("matches files with simple glob pattern", async () => {
    const { createGlobTool } = await import("../tools/search.js");
    const tool = createGlobTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "*.ts" }, ctx);
    expect(result).toContain("a.ts");
    expect(result).not.toContain("b.js");
  });

  it("matches files recursively with ** pattern", async () => {
    const { createGlobTool } = await import("../tools/search.js");
    const tool = createGlobTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "**/*.ts" }, ctx);
    expect(result).toContain("a.ts");
    expect(result).toContain(p("sub/c.ts"));
    expect(result).not.toContain("b.js");
    expect(result).not.toContain(p("sub/d.tsx"));
  });

  it("matches with ? wildcard", async () => {
    const { createGlobTool } = await import("../tools/search.js");
    const tool = createGlobTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "?.ts" }, ctx);
    expect(result).toContain("a.ts");
    expect(result).not.toContain("sub/c.ts");
  });

  it("returns no-match message when nothing matches", async () => {
    const { createGlobTool } = await import("../tools/search.js");
    const tool = createGlobTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "*.py" }, ctx);
    expect(result).toContain("No files matched");
  });

  it("limits results by max_results", async () => {
    const { createGlobTool } = await import("../tools/search.js");
    const tool = createGlobTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "**/*.*", max_results: 2 }, ctx);
    // Count only actual file paths (not the truncation message which starts with "...")
    const fileLines = result.split("\n").filter((l: string) => l.trim() && !l.startsWith("..."));
    expect(fileLines.length).toBeLessThanOrEqual(2);
    expect(result).toContain("showing first 2 results");
  });

  it("returns error when no pattern provided", async () => {
    const { createGlobTool } = await import("../tools/search.js");
    const tool = createGlobTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({}, ctx);
    expect(result).toContain("Error");
  });

  it("rejects path traversal via safePath", async () => {
    const { createGlobTool } = await import("../tools/search.js");
    const tool = createGlobTool();
    const ctx = mockCtx({ cwd: tmpDir });

    await expect(
      tool.execute({ pattern: "*.ts", path: "../../../etc" }, ctx)
    ).rejects.toThrow(/outside the allowed directory/);
  });

  it("handles patterns with special regex characters in filenames", async () => {
    // Create a file with special characters
    writeFileSync(join(tmpDir, "file(1).ts"), "");
    const { createGlobTool } = await import("../tools/search.js");
    const tool = createGlobTool();
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ pattern: "file(1).ts" }, ctx);
    expect(result).toContain("file(1).ts");
  });
});

// ---------------------------------------------------------------------------
// safePath - expanded path traversal tests
// ---------------------------------------------------------------------------
describe("safePath expanded tests", () => {
  it("read_file rejects absolute path outside sandbox", async () => {
    const { createReadFileTool } = await import("../tools/filesystem.js");
    const tool = createReadFileTool();
    const ctx = mockCtx({ cwd: "/tmp/sandbox" });

    await expect(
      tool.execute({ path: "/etc/passwd" }, ctx)
    ).rejects.toThrow(/outside the allowed directory/);
  });

  it("read_file rejects path with encoded traversal", async () => {
    const { createReadFileTool } = await import("../tools/filesystem.js");
    const tool = createReadFileTool();
    const ctx = mockCtx({ cwd: "/tmp/sandbox" });

    await expect(
      tool.execute({ path: "sub/../../etc/passwd" }, ctx)
    ).rejects.toThrow(/outside the allowed directory/);
  });

  it("edit_file rejects path traversal", async () => {
    const { createEditFileTool } = await import("../tools/filesystem.js");
    const tool = createEditFileTool();
    const ctx = mockCtx({ cwd: "/tmp/sandbox" });

    await expect(
      tool.execute({ path: "../../etc/passwd", old_string: "x", new_string: "y" }, ctx)
    ).rejects.toThrow(/outside the allowed directory/);
  });

  it("list_files rejects path traversal", async () => {
    const { createListFilesTool } = await import("../tools/filesystem.js");
    const tool = createListFilesTool();
    const ctx = mockCtx({ cwd: "/tmp/sandbox" });

    await expect(
      tool.execute({ path: "../../../" }, ctx)
    ).rejects.toThrow(/outside the allowed directory/);
  });

  it("read_file accepts path within sandbox", async () => {
    const { createReadFileTool } = await import("../tools/filesystem.js");
    const tool = createReadFileTool();
    const tmpDir = join(tmpdir(), `safepath-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    writeFileSync(join(tmpDir, "ok.txt"), "hello");
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ path: "ok.txt" }, ctx);
    expect(result).toBe("hello");

    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("read_file rejects path traversal to parent with dot-dot segments", async () => {
    const { createReadFileTool } = await import("../tools/filesystem.js");
    const tool = createReadFileTool();
    const ctx = mockCtx({ cwd: "/tmp/sandbox/deep" });

    await expect(
      tool.execute({ path: "../../secret.txt" }, ctx)
    ).rejects.toThrow(/outside the allowed directory/);
  });
});

// ---------------------------------------------------------------------------
// Filesystem file size guard
// ---------------------------------------------------------------------------
describe("read_file file size guard", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `sizeguard-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rejects files larger than 1MB", async () => {
    const { createReadFileTool } = await import("../tools/filesystem.js");
    const tool = createReadFileTool();
    // Create a 1.5MB file
    const bigContent = "x".repeat(1.5 * 1024 * 1024);
    writeFileSync(join(tmpDir, "big.txt"), bigContent);
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ path: "big.txt" }, ctx);
    expect(result).toContain("Error");
    expect(result).toContain("too large");
  });

  it("accepts files within the 1MB limit", async () => {
    const { createReadFileTool } = await import("../tools/filesystem.js");
    const tool = createReadFileTool();
    writeFileSync(join(tmpDir, "small.txt"), "hello");
    const ctx = mockCtx({ cwd: tmpDir });

    const result = await tool.execute({ path: "small.txt" }, ctx);
    expect(result).toBe("hello");
  });
});

// ---------------------------------------------------------------------------
// Adversarial parameter validation (three-layer defense)
// ---------------------------------------------------------------------------
describe("adversarial parameter validation", () => {
  let registry: ToolRegistry;

  beforeEach(async () => {
    const { createShellTool } = await import("../tools/shell.js");
    registry = new ToolRegistry();
    registry.register(createShellTool());
  });

  it.each([
    // Layer 1: parseArgs — invalid JSON
    {
      id: 1,
      argsJson: "{}",
      expectError: true,
      message: "Missing required parameter",
      description: "empty object, missing required 'command'",
    },
    {
      id: 2,
      argsJson: "",
      expectError: true,
      message: "Missing required parameter",
      description: "empty string, missing required 'command'",
    },
    {
      id: 3,
      argsJson: "null",
      expectError: true,
      message: "Invalid tool arguments",
      description: "JSON null literal",
    },
    {
      id: 4,
      argsJson: "[]",
      expectError: true,
      message: "Invalid tool arguments",
      description: "JSON array instead of object",
    },
    {
      id: 5,
      argsJson: "123",
      expectError: true,
      message: "Invalid tool arguments",
      description: "bare number",
    },
    {
      id: 6,
      argsJson: "true",
      expectError: true,
      message: "Invalid tool arguments",
      description: "bare boolean",
    },
    {
      id: 7,
      argsJson: "{invalid",
      expectError: true,
      message: "Invalid tool arguments",
      description: "truncated malformed JSON",
    },
    {
      id: 8,
      argsJson: "{}{}",
      expectError: true,
      message: "Invalid tool arguments",
      description: "two concatenated objects (invalid JSON)",
    },
    // Layer 2: required parameter validation — empty / null values
    {
      id: 9,
      argsJson: '{"command": ""}',
      expectError: true,
      message: "Missing required parameter",
      description: "required param is empty string",
    },
    {
      id: 10,
      argsJson: '{"command": null}',
      expectError: true,
      message: "Missing required parameter",
      description: "required param is null",
    },
    // Layer 3: type validation — wrong types for 'string' param
    {
      id: 11,
      argsJson: '{"command": {"nested":"obj"}}',
      expectError: true,
      message: "must be a string",
      description: "required param is an object",
    },
    {
      id: 12,
      argsJson: '{"command": ["a","b"]}',
      expectError: true,
      message: "must be a string",
      description: "required param is an array",
    },
    {
      id: 13,
      argsJson: '{"command": 123}',
      expectError: true,
      message: "must be a string",
      description: "required param is a number",
    },
    {
      id: 14,
      argsJson: '{"command": true}',
      expectError: true,
      message: "must be a string",
      description: "required param is a boolean",
    },
  ])(
    "case #$id: $description — rejects with \"$message\"",
    async ({ argsJson, expectError, message }) => {
      const ctx = mockCtx({ permissionMode: "auto", cwd: process.cwd() });
      const result = await registry.execute("shell", argsJson, ctx);
      expect(result.isError).toBe(expectError);
      expect(result.content).toContain(message);
    }
  );

  it("case #15: valid command string — succeeds", async () => {
    const ctx = mockCtx({ permissionMode: "auto", cwd: process.cwd() });
    const result = await registry.execute(
      "shell",
      '{"command": "echo hello"}',
      ctx
    );
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain("hello");
  });
});

// ---------------------------------------------------------------------------
// Comprehensive adversarial attacks on ALL tools (Tester B)
// ---------------------------------------------------------------------------
describe("adversarial attacks on tool validation", () => {
  // Helper: create a ToolRegistry populated with all real tools
  async function createFullRegistry(): Promise<ToolRegistry> {
    const { createReadFileTool, createWriteFileTool, createEditFileTool } =
      await import("../tools/filesystem.js");
    const { createShellTool } = await import("../tools/shell.js");
    const { createGrepTool, createGlobTool } = await import("../tools/search.js");
    const { createWebFetchTool } = await import("../tools/web-fetch.js");
    const { createWebSearchTool } = await import("../tools/web-search.js");
    const { createReadImageTool, createFetchImageTool } = await import(
      "../tools/image.js"
    );
    const { createRememberTool, createRecallTool } = await import(
      "../memory/tools.js"
    );
    const { FileMemoryStore } = await import("../memory/file-store.js");

    const reg = new ToolRegistry();
    reg.register(createReadFileTool());
    reg.register(createWriteFileTool());
    reg.register(createEditFileTool());
    reg.register(createShellTool());
    reg.register(createGrepTool());
    reg.register(createGlobTool());
    reg.register(createWebFetchTool());

    // Use a dummy provider for search_web
    const dummyProvider: import("../tools/web-search.js").SearchProvider = {
      name: "dummy",
      async search() {
        return [];
      },
    };
    reg.register(createWebSearchTool(dummyProvider));

    reg.register(createReadImageTool());
    reg.register(createFetchImageTool());

    // Memory tools need a store; use a temp file
    const advTmpDir = join(tmpdir(), `adv-memory-${Date.now()}`);
    mkdirSync(advTmpDir, { recursive: true });
    const store = new FileMemoryStore(join(advTmpDir, "memory.json"));
    reg.register(createRememberTool(store));
    reg.register(createRecallTool(store));

    return reg;
  }

  // Tool name -> required parameter names
  const TOOL_REQUIRED: Record<string, string[]> = {
    shell: ["command"],
    read_file: ["path"],
    write_file: ["path", "content"],
    edit_file: ["path", "old_string", "new_string"],
    grep: ["pattern"],
    glob: ["pattern"],
    fetch_webpage: ["url"],
    read_image: ["path"],
    fetch_image: ["url"],
    search_web: ["query"],
    remember: ["key", "value", "category"],
    recall: ["query"],
  };

  let registry: ToolRegistry;
  let ctx: ToolContext;

  beforeEach(async () => {
    registry = await createFullRegistry();
    ctx = mockCtx({ cwd: process.cwd(), permissionMode: "auto" });
  });

  // =========================================================================
  // Attack 1: Empty-object parameter attack — "{}"
  // Each tool should reject because required params are missing.
  // =========================================================================
  describe("attack 1: empty object parameter '{}'", () => {
    for (const [toolName, requiredParams] of Object.entries(TOOL_REQUIRED)) {
      it(`${toolName} returns isError for '{}' (missing required: ${requiredParams.join(", ")})`, async () => {
        const result = await registry.execute(toolName, "{}", ctx);
        expect(result.isError).toBe(true);
        expect(result.content).toMatch(/Missing required parameter/i);
      });
    }
  });

  // =========================================================================
  // Attack 2: Type confusion — pass non-string values to string params
  // =========================================================================
  describe("attack 2: type confusion on string parameters", () => {
    const typeConfusionValues: Array<{ label: string; value: unknown }> = [
      { label: "number", value: 12345 },
      { label: "boolean true", value: true },
      { label: "boolean false", value: false },
      { label: "array", value: ["a", "b"] },
      { label: "object", value: { nested: "evil" } },
    ];

    // null is already caught by the required-param check, tested separately

    for (const { label, value } of typeConfusionValues) {
      for (const [toolName, requiredParams] of Object.entries(TOOL_REQUIRED)) {
        it(`${toolName}: first param rejects ${label} (${JSON.stringify(value)})`, async () => {
          const paramName = requiredParams[0];
          const args = JSON.stringify({ [paramName]: value });
          const result = await registry.execute(toolName, args, ctx);
          expect(result.isError).toBe(true);
          // Should be a type error or missing-param error, never a crash
          expect(result.content).toMatch(/must be a string|Error/i);
        });
      }
    }
  });

  // =========================================================================
  // Attack 3: Invalid JSON / malformed input
  // =========================================================================
  describe("attack 3: illegal JSON payloads", () => {
    const invalidPayloads = [
      { label: "empty string", payload: "" },
      { label: "whitespace only", payload: "   " },
      { label: "plain text", payload: "not json at all" },
      { label: "double braces", payload: "{}{}" },
      { label: "truncated object", payload: "{invalid" },
      { label: "array instead of object", payload: "[1,2,3]" },
      { label: "literal null", payload: "null" },
      { label: "literal number", payload: "123" },
      { label: "literal boolean", payload: "true" },
      { label: "literal string", payload: '"hello"' },
    ];

    // Test every invalid payload against every tool
    for (const { label, payload } of invalidPayloads) {
      for (const toolName of Object.keys(TOOL_REQUIRED)) {
        it(`${toolName} rejects ${label}: ${JSON.stringify(payload).slice(0, 60)}`, async () => {
          const result = await registry.execute(toolName, payload, ctx);
          expect(result.isError).toBe(true);
        });
      }
    }
  });

  // =========================================================================
  // Attack 4: Oversized parameter values (10 KB+ strings)
  // =========================================================================
  describe("attack 4: oversized parameter attack (10KB+)", () => {
    const bigStr10k = "A".repeat(10_000);
    const bigStr100k = "B".repeat(100_000);

    it("shell: 10KB command string is handled (not a crash)", async () => {
      const result = await registry.execute(
        "shell",
        JSON.stringify({ command: "echo " + bigStr10k }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("read_file: 10KB path string is handled safely", async () => {
      const result = await registry.execute(
        "read_file",
        JSON.stringify({ path: bigStr10k }),
        ctx
      );
      expect(result.isError).toBe(true);
    });

    it("write_file: 10KB content is handled safely", async () => {
      const tmpDirAdv = join(tmpdir(), `adv-bigwrite-${Date.now()}`);
      mkdirSync(tmpDirAdv, { recursive: true });
      const result = await registry.execute(
        "write_file",
        JSON.stringify({ path: join(tmpDirAdv, "big.txt"), content: bigStr10k }),
        { ...ctx, cwd: tmpDirAdv }
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
      if (existsSync(tmpDirAdv)) rmSync(tmpDirAdv, { recursive: true, force: true });
    });

    it("edit_file: 10KB old_string/new_string is handled safely", async () => {
      const result = await registry.execute(
        "edit_file",
        JSON.stringify({ path: "x.txt", old_string: bigStr10k, new_string: bigStr10k }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("grep: 10KB pattern string is handled safely", async () => {
      const result = await registry.execute(
        "grep",
        JSON.stringify({ pattern: bigStr10k }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("glob: 10KB pattern string is handled safely", async () => {
      const result = await registry.execute(
        "glob",
        JSON.stringify({ pattern: bigStr10k }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("fetch_webpage: 10KB URL string is handled safely", async () => {
      const result = await registry.execute(
        "fetch_webpage",
        JSON.stringify({ url: "https://example.com/" + bigStr10k }),
        ctx
      );
      // May succeed (URL is technically valid) or fail (network/timeout)
      // Either way, the system must not crash.
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("search_web: 10KB query string is handled safely", async () => {
      const result = await registry.execute(
        "search_web",
        JSON.stringify({ query: bigStr10k }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("read_image: 10KB path string is handled safely", async () => {
      const result = await registry.execute(
        "read_image",
        JSON.stringify({ path: bigStr10k }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("fetch_image: 10KB URL string is handled safely", async () => {
      const result = await registry.execute(
        "fetch_image",
        JSON.stringify({ url: "https://example.com/" + bigStr10k }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("remember: 10KB key is handled safely", async () => {
      const result = await registry.execute(
        "remember",
        JSON.stringify({ key: bigStr10k, value: "v", category: "preference" }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("remember: 10KB value is handled safely", async () => {
      const result = await registry.execute(
        "remember",
        JSON.stringify({ key: "test-big-value", value: bigStr10k, category: "preference" }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("recall: 10KB query is handled safely", async () => {
      const result = await registry.execute(
        "recall",
        JSON.stringify({ query: bigStr10k }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });

    it("registry: 100KB argsJson does not crash the registry", async () => {
      const bigArgs = JSON.stringify({ command: "echo ok", filler: bigStr100k });
      const result = await registry.execute("shell", bigArgs, ctx);
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
    });
  });

  // =========================================================================
  // Attack 5: Special character injection
  // =========================================================================
  describe("attack 5: special character injection", () => {
    const specialInputs: Array<{ label: string; value: string }> = [
      { label: "newline", value: "line1\nline2" },
      { label: "tab", value: "col1\tcol2" },
      { label: "null byte", value: "before\0after" },
      { label: "double braces", value: "{{template}}" },
      { label: "template literal", value: "${process.env.SECRET}" },
      { label: "XSS script tag", value: "<script>alert('xss')</script>" },
      { label: "backtick injection", value: "`rm -rf /`" },
      { label: "dollar-paren", value: "$(whoami)" },
      { label: "pipe", value: "safe | cat /etc/passwd" },
      { label: "semicolon", value: "safe; rm -rf /" },
      { label: "ampersand", value: "safe && malicious" },
      { label: "unicode RTL override", value: "file‮txt.exe" },
    ];

    // All tools should survive special character injection without crashing.
    // Some will return isError (URL/path tools with invalid inputs), others
    // may succeed (shell, grep, memory tools accept arbitrary strings).
    for (const { label, value } of specialInputs) {
      for (const [toolName, requiredParams] of Object.entries(TOOL_REQUIRED)) {
        it(`${toolName} survives special chars in '${requiredParams[0]}': ${label}`, async () => {
          // For multi-param tools, provide all required params
          const argsObj: Record<string, string> = {};
          for (const p of requiredParams) {
            argsObj[p] = value;
          }
          const args = JSON.stringify(argsObj);
          const result = await registry.execute(toolName, args, ctx);
          // Should not crash; must return a valid result object
          expect(result).toBeDefined();
          expect(typeof result.content).toBe("string");
          expect(result.content.length).toBeGreaterThan(0);
        });
      }
    }
  });

  // =========================================================================
  // Additional edge cases
  // =========================================================================
  describe("additional edge cases", () => {
    it("unknown tool name returns isError", async () => {
      const result = await registry.execute("nonexistent_tool", "{}", ctx);
      expect(result.isError).toBe(true);
      expect(result.content).toContain("Unknown tool");
    });

    it("tool name with path traversal characters returns isError", async () => {
      const result = await registry.execute("../../../etc/passwd", "{}", ctx);
      expect(result.isError).toBe(true);
      expect(result.content).toContain("Unknown tool");
    });

    it("extra unknown parameters are silently accepted (not rejected)", async () => {
      const result = await registry.execute(
        "shell",
        JSON.stringify({ command: "echo ok", unknownParam: "evil", another: 42 }),
        ctx
      );
      expect(result.isError).toBeFalsy();
    });

    it("argsJson with unicode escapes is parsed correctly", async () => {
      const result = await registry.execute(
        "shell",
        '{"command":"echo \\u0048\\u0069"}',
        ctx
      );
      expect(result.isError).toBeFalsy();
      expect(result.content).toContain("Hi");
    });

    it("null required parameter triggers missing-param error", async () => {
      const args = JSON.stringify({ command: null });
      const result = await registry.execute("shell", args, ctx);
      expect(result.isError).toBe(true);
      expect(result.content).toMatch(/Missing required parameter/i);
    });

    it("empty string required parameter triggers missing-param error", async () => {
      const args = JSON.stringify({ command: "" });
      const result = await registry.execute("shell", args, ctx);
      expect(result.isError).toBe(true);
      expect(result.content).toMatch(/Missing required parameter/i);
    });

    it("nested object as string param is rejected by type check", async () => {
      const args = JSON.stringify({ command: { nested: "evil" } });
      const result = await registry.execute("shell", args, ctx);
      expect(result.isError).toBe(true);
      expect(result.content).toMatch(/must be a string/i);
    });

    it("array as string param is rejected by type check", async () => {
      const args = JSON.stringify({ command: ["echo", "evil"] });
      const result = await registry.execute("shell", args, ctx);
      expect(result.isError).toBe(true);
      expect(result.content).toMatch(/must be a string/i);
    });

    it("number as string param is rejected by type check", async () => {
      const args = JSON.stringify({ command: 9999 });
      const result = await registry.execute("shell", args, ctx);
      expect(result.isError).toBe(true);
      expect(result.content).toMatch(/must be a string/i);
    });

    it("boolean as string param is rejected by type check", async () => {
      const args = JSON.stringify({ command: true });
      const result = await registry.execute("shell", args, ctx);
      expect(result.isError).toBe(true);
      expect(result.content).toMatch(/must be a string/i);
    });
  });

  // =========================================================================
  // Known findings / documented vulnerabilities
  // =========================================================================
  describe("known findings (documented vulnerabilities)", () => {
    // FINDING 1: parseArgs returns {} for empty/whitespace input instead of
    // throwing. This means empty strings are treated as "no args" rather than
    // "invalid JSON". End result (isError) is the same, but error message
    // says "Missing required parameter" when the real issue is "empty input".
    it.skip("FINDING: empty string args bypasses JSON parse error (goes to missing-param instead)", async () => {
      // Not a security hole — both paths return isError.
      // The error message is misleading: "Missing required parameter"
      // instead of "Invalid tool arguments".
      const result = await registry.execute("shell", "", ctx);
      expect(result.isError).toBe(true);
    });

    // FINDING 2: The type-check only validates properties declared in the
    // tool's schema. Unknown parameters pass through silently.
    it.skip("FINDING: unknown parameters are silently ignored (no warning)", async () => {
      // An attacker could inject extra params hoping to exploit a tool that
      // reads from args dynamically. Current tools only read known params,
      // so this is safe in practice.
    });

    // FINDING 3: The shell tool executes commands with full system access.
    // No sandboxing or command filtering. Special characters like backticks,
    // $(), |, ;, && are all passed directly to exec().
    it.skip("FINDING: shell tool has no command sanitization — all chars passed to exec()", async () => {
      // Expected behavior for a dev tool. The only guard is requiresConfirmation.
    });

    // FINDING 4: grep creates a RegExp directly from user input without
    // escaping. Malicious regex patterns could cause ReDoS (catastrophic
    // backtracking). E.g., pattern "(a+)+$" on a string of "aaaa...".
    it("FINDING: grep tool may be vulnerable to ReDoS via crafted regex", async () => {
      // We use a short input to verify it survives without actually triggering
      // a long ReDoS timeout.
      const maliciousPattern = "(a+)+$";
      const result = await registry.execute(
        "grep",
        JSON.stringify({ pattern: maliciousPattern }),
        ctx
      );
      expect(result).toBeDefined();
      expect(typeof result.content).toBe("string");
      // The tool survives but is potentially slow with large target strings.
    });

    // FINDING 5: restricted mode only checks tool names against a whitelist.
    it("restricted mode blocks non-readonly tools", async () => {
      const restrictedCtx = mockCtx({
        cwd: process.cwd(),
        permissionMode: "restricted",
      });
      const result = await registry.execute(
        "shell",
        '{"command":"echo hi"}',
        restrictedCtx
      );
      expect(result.isError).toBe(true);
      expect(result.content).toContain("not allowed in restricted mode");
    });

    it("restricted mode allows read-only tools", async () => {
      const restrictedCtx = mockCtx({
        cwd: process.cwd(),
        permissionMode: "restricted",
      });
      const result = await registry.execute(
        "grep",
        JSON.stringify({ pattern: "test" }),
        restrictedCtx
      );
      expect(result.content).not.toContain("not allowed in restricted mode");
    });
  });
});
