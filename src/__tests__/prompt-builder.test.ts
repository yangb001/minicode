import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PromptBuilder, buildSystemPrompt } from "../agent/prompt-builder.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
let tmpDir: string;

beforeEach(() => {
  tmpDir = join(tmpdir(), `prompt-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tmpDir, { recursive: true });
});

afterEach(() => {
  if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// PromptBuilder
// ---------------------------------------------------------------------------
describe("PromptBuilder", () => {
  it("builds prompt with default configuration", async () => {
    // Create a minimal project structure
    writeFileSync(join(tmpDir, "index.ts"), "console.log('hello');");

    const builder = new PromptBuilder({ cwd: tmpDir });
    const prompt = await builder.build();

    expect(prompt).toContain("You are a helpful AI coding assistant");
    expect(prompt).toContain("index.ts");
  });

  it("uses custom basePrompt when provided", async () => {
    const builder = new PromptBuilder({
      cwd: tmpDir,
      systemPrompt: {
        basePrompt: "You are a custom assistant.",
      },
    });

    const prompt = await builder.build();

    expect(prompt).toContain("You are a custom assistant.");
    expect(prompt).not.toContain("You are a helpful AI coding assistant");
  });

  it("includes project structure by default", async () => {
    mkdirSync(join(tmpDir, "src"));
    writeFileSync(join(tmpDir, "src", "main.ts"), "// main");
    writeFileSync(join(tmpDir, "package.json"), "{}");

    const builder = new PromptBuilder({ cwd: tmpDir });
    const prompt = await builder.build();

    expect(prompt).toContain("Project structure:");
    expect(prompt).toContain("src/");
    expect(prompt).toContain("main.ts");
    expect(prompt).toContain("package.json");
  });

  it("excludes project structure when includeProjectStructure is false", async () => {
    writeFileSync(join(tmpDir, "index.ts"), "// code");

    const builder = new PromptBuilder({
      cwd: tmpDir,
      systemPrompt: {
        includeProjectStructure: false,
      },
    });

    const prompt = await builder.build();

    expect(prompt).not.toContain("Project structure:");
    expect(prompt).not.toContain("index.ts");
  });

  it("respects projectStructureDepth setting", async () => {
    mkdirSync(join(tmpDir, "a"));
    mkdirSync(join(tmpDir, "a", "b"));
    mkdirSync(join(tmpDir, "a", "b", "c"));
    writeFileSync(join(tmpDir, "a", "b", "c", "deep.ts"), "// deep");

    const builder = new PromptBuilder({
      cwd: tmpDir,
      systemPrompt: {
        projectStructureDepth: 1,
      },
    });

    const prompt = await builder.build();

    // Depth 1 should show a/ but not b/c/deep.ts
    expect(prompt).toContain("a/");
    // deep.ts is at depth 3, should not appear
    expect(prompt).not.toContain("deep.ts");
  });

  it("skips node_modules, dist, build directories", async () => {
    mkdirSync(join(tmpDir, "node_modules"));
    mkdirSync(join(tmpDir, "dist"));
    mkdirSync(join(tmpDir, "build"));
    writeFileSync(join(tmpDir, "src.ts"), "// code");

    const builder = new PromptBuilder({ cwd: tmpDir });
    const prompt = await builder.build();

    expect(prompt).not.toContain("node_modules");
    expect(prompt).not.toContain("dist/");
    expect(prompt).not.toContain("build/");
    expect(prompt).toContain("src.ts");
  });

  it("loads instruction from AGENT.md", async () => {
    writeFileSync(join(tmpDir, "AGENT.md"), "# Agent Instructions\nBe concise.");

    const builder = new PromptBuilder({ cwd: tmpDir });
    const prompt = await builder.build();

    expect(prompt).toContain("Project instructions:");
    expect(prompt).toContain("Agent Instructions");
    expect(prompt).toContain("Be concise.");
  });

  it("loads instruction from CLAUDE.md when AGENT.md is missing", async () => {
    writeFileSync(join(tmpDir, "CLAUDE.md"), "# Claude Instructions\nFollow rules.");

    const builder = new PromptBuilder({ cwd: tmpDir });
    const prompt = await builder.build();

    expect(prompt).toContain("Claude Instructions");
    expect(prompt).toContain("Follow rules.");
  });

  it("loads instruction from .agent-instructions.md as fallback", async () => {
    writeFileSync(join(tmpDir, ".agent-instructions.md"), "Custom instructions here.");

    const builder = new PromptBuilder({ cwd: tmpDir });
    const prompt = await builder.build();

    expect(prompt).toContain("Custom instructions here.");
  });

  it("prioritizes AGENT.md over CLAUDE.md", async () => {
    writeFileSync(join(tmpDir, "AGENT.md"), "AGENT content");
    writeFileSync(join(tmpDir, "CLAUDE.md"), "CLAUDE content");

    const builder = new PromptBuilder({ cwd: tmpDir });
    const prompt = await builder.build();

    expect(prompt).toContain("AGENT content");
    expect(prompt).not.toContain("CLAUDE content");
  });

  it("excludes instructions when includeInstructions is false", async () => {
    writeFileSync(join(tmpDir, "AGENT.md"), "Should not appear");

    const builder = new PromptBuilder({
      cwd: tmpDir,
      systemPrompt: {
        includeInstructions: false,
      },
    });

    const prompt = await builder.build();

    expect(prompt).not.toContain("Project instructions:");
    expect(prompt).not.toContain("Should not appear");
  });

  it("uses custom instructionFiles", async () => {
    writeFileSync(join(tmpDir, "CUSTOM.md"), "Custom file content");

    const builder = new PromptBuilder({
      cwd: tmpDir,
      systemPrompt: {
        instructionFiles: ["CUSTOM.md"],
      },
    });

    const prompt = await builder.build();

    expect(prompt).toContain("Custom file content");
  });

  it("appends extraInstructions", async () => {
    const builder = new PromptBuilder({
      cwd: tmpDir,
      systemPrompt: {
        extraInstructions: "Always use TypeScript.",
      },
    });

    const prompt = await builder.build();

    expect(prompt).toContain("Always use TypeScript.");
  });

  it("handles missing instruction files gracefully", async () => {
    // No instruction files exist
    const builder = new PromptBuilder({ cwd: tmpDir });
    const prompt = await builder.build();

    // Should not crash, and should not contain "Project instructions:"
    expect(prompt).not.toContain("Project instructions:");
  });

  it("handles non-existent directory gracefully", async () => {
    const builder = new PromptBuilder({ cwd: "/nonexistent/path/that/does/not/exist" });
    const prompt = await builder.build();

    // Should not crash
    expect(prompt).toContain("You are a helpful AI coding assistant");
  });

  it("includes current date and time in the prompt", async () => {
    const builder = new PromptBuilder({ cwd: tmpDir });
    const prompt = await builder.build();

    expect(prompt).toContain("Current date and time:");

    const now = new Date();
    const year = now.getFullYear().toString();
    // The prompt should contain the current year at minimum
    expect(prompt).toContain(year);
  });

  it("builds prompt with all options combined", async () => {
    writeFileSync(join(tmpDir, "AGENT.md"), "Project rules.");
    writeFileSync(join(tmpDir, "app.ts"), "// app code");

    const builder = new PromptBuilder({
      cwd: tmpDir,
      systemPrompt: {
        basePrompt: "Custom base.",
        includeProjectStructure: true,
        projectStructureDepth: 2,
        includeInstructions: true,
        instructionFiles: ["AGENT.md"],
        extraInstructions: "Extra stuff.",
      },
    });

    const prompt = await builder.build();

    expect(prompt).toContain("Custom base.");
    expect(prompt).toContain("Project structure:");
    expect(prompt).toContain("app.ts");
    expect(prompt).toContain("Project instructions:");
    expect(prompt).toContain("Project rules.");
    expect(prompt).toContain("Extra stuff.");
  });
});

// ---------------------------------------------------------------------------
// buildSystemPrompt convenience function
// ---------------------------------------------------------------------------
describe("buildSystemPrompt", () => {
  it("creates a PromptBuilder and returns the built prompt", async () => {
    writeFileSync(join(tmpDir, "test.ts"), "// test");

    const prompt = await buildSystemPrompt(tmpDir);

    expect(prompt).toContain("You are a helpful AI coding assistant");
    expect(prompt).toContain("test.ts");
  });

  it("passes systemPrompt config to the builder", async () => {
    const prompt = await buildSystemPrompt(tmpDir, {
      basePrompt: "Via convenience function.",
    });

    expect(prompt).toContain("Via convenience function.");
  });
});
