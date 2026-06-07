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

    it("handles invalid JSON gracefully (uses empty args)", async () => {
      registry.register(mockTool("t"));
      const result = await registry.execute("t", "NOT JSON!!!", mockCtx());
      expect(result.isError).toBeUndefined();
      expect(result.content).toBe("ok");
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
