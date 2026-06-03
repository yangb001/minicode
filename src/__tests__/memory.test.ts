import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FileMemoryStore } from "../memory/file-store.js";
import { createRememberTool, createRecallTool } from "../memory/tools.js";
import type { ToolContext } from "../tools/registry.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function mockCtx(): ToolContext {
  return {
    cwd: "/tmp",
    permissionMode: "confirm",
    confirm: async () => true,
  };
}

// ---------------------------------------------------------------------------
// FileMemoryStore
// ---------------------------------------------------------------------------
describe("FileMemoryStore", () => {
  let tmpDir: string;
  let filePath: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `memory-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    filePath = join(tmpDir, "memory.json");
  });

  afterEach(() => {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("set() saves a memory entry", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "value1", "preference", ["tag1"]);

    const entry = await store.get("key1");
    expect(entry).not.toBeNull();
    expect(entry!.key).toBe("key1");
    expect(entry!.value).toBe("value1");
    expect(entry!.category).toBe("preference");
    expect(entry!.tags).toEqual(["tag1"]);
    expect(entry!.id).toBeDefined();
    expect(entry!.createdAt).toBeDefined();
    expect(entry!.updatedAt).toBeDefined();
  });

  it("get() returns null for non-existent key", async () => {
    const store = new FileMemoryStore(filePath);
    const entry = await store.get("nonexistent");
    expect(entry).toBeNull();
  });

  it("set() updates an existing entry", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "original", "preference");
    await store.set("key1", "updated", "project", ["new-tag"]);

    const entry = await store.get("key1");
    expect(entry!.value).toBe("updated");
    expect(entry!.category).toBe("project");
    expect(entry!.tags).toEqual(["new-tag"]);
  });

  it("delete() removes an entry", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "value1", "preference");
    await store.delete("key1");

    const entry = await store.get("key1");
    expect(entry).toBeNull();
  });

  it("delete() does nothing for non-existent key", async () => {
    const store = new FileMemoryStore(filePath);
    await store.delete("nonexistent"); // should not throw
  });

  it("list() returns all entries", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "value1", "preference");
    await store.set("key2", "value2", "project");
    await store.set("key3", "value3", "summary");

    const entries = await store.list();
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.key).sort()).toEqual(["key1", "key2", "key3"]);
  });

  it("list(category) filters by category", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "value1", "preference");
    await store.set("key2", "value2", "project");
    await store.set("key3", "value3", "preference");

    const entries = await store.list("preference");
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.category === "preference")).toBe(true);
  });

  it("search() finds entries by key", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("user-language", "English", "preference");
    await store.set("project-framework", "React", "project");

    const results = await store.search("language");
    expect(results).toHaveLength(1);
    expect(results[0].key).toBe("user-language");
  });

  it("search() finds entries by value", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "TypeScript is great", "preference");
    await store.set("key2", "Python is also good", "preference");

    const results = await store.search("TypeScript");
    expect(results).toHaveLength(1);
    expect(results[0].key).toBe("key1");
  });

  it("search() finds entries by tags", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "value1", "preference", ["important", "lang"]);
    await store.set("key2", "value2", "project", ["framework"]);

    const results = await store.search("important");
    expect(results).toHaveLength(1);
    expect(results[0].key).toBe("key1");
  });

  it("search() is case-insensitive", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("MyKey", "MyValue", "preference");

    const results = await store.search("mykey");
    expect(results).toHaveLength(1);
  });

  it("search() returns empty array when no match", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "value1", "preference");

    const results = await store.search("nonexistent");
    expect(results).toHaveLength(0);
  });

  it("clear() removes all entries", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "value1", "preference");
    await store.set("key2", "value2", "project");

    await store.clear();

    const entries = await store.list();
    expect(entries).toHaveLength(0);
  });

  it("persists data to file", async () => {
    const store1 = new FileMemoryStore(filePath);
    await store1.set("persist-key", "persist-value", "preference", ["tag"]);

    // Read the file directly to verify persistence
    const raw = readFileSync(filePath, "utf-8");
    const data = JSON.parse(raw);
    expect(data).toHaveLength(1);
    expect(data[0].key).toBe("persist-key");
    expect(data[0].value).toBe("persist-value");

    // Create a new store instance and verify it loads persisted data
    const store2 = new FileMemoryStore(filePath);
    const entry = await store2.get("persist-key");
    expect(entry).not.toBeNull();
    expect(entry!.value).toBe("persist-value");
  });

  it("handles corrupted file gracefully", async () => {
    mkdirSync(join(tmpDir, "sub"), { recursive: true });
    const badPath = join(tmpDir, "sub", "bad.json");

    // Write invalid JSON
    const { writeFileSync } = await import("node:fs");
    writeFileSync(badPath, "not valid json{{{", "utf-8");

    const store = new FileMemoryStore(badPath);
    // Should not throw, just start with empty data
    const entries = await store.list();
    expect(entries).toHaveLength(0);
  });

  it("set() defaults tags to empty array", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "value1", "preference");

    const entry = await store.get("key1");
    expect(entry!.tags).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// remember tool
// ---------------------------------------------------------------------------
describe("remember tool", () => {
  let tmpDir: string;
  let filePath: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `remember-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    filePath = join(tmpDir, "memory.json");
  });

  afterEach(() => {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("saves a memory and returns confirmation", async () => {
    const store = new FileMemoryStore(filePath);
    const tool = createRememberTool(store);
    const ctx = mockCtx();

    const result = await tool.execute(
      { key: "user-lang", value: "TypeScript", category: "preference", tags: ["lang"] },
      ctx
    );

    expect(result).toContain("Remembered");
    expect(result).toContain("user-lang");

    // Verify it was actually saved
    const entry = await store.get("user-lang");
    expect(entry).not.toBeNull();
    expect(entry!.value).toBe("TypeScript");
  });

  it("returns error when no key provided", async () => {
    const store = new FileMemoryStore(filePath);
    const tool = createRememberTool(store);

    const result = await tool.execute({ value: "v", category: "preference" }, mockCtx());
    expect(result).toContain("Error");
    expect(result).toContain("key");
  });

  it("returns error when no value provided", async () => {
    const store = new FileMemoryStore(filePath);
    const tool = createRememberTool(store);

    const result = await tool.execute({ key: "k", category: "preference" }, mockCtx());
    expect(result).toContain("Error");
    expect(result).toContain("value");
  });

  it("returns error for invalid category", async () => {
    const store = new FileMemoryStore(filePath);
    const tool = createRememberTool(store);

    const result = await tool.execute(
      { key: "k", value: "v", category: "invalid-category" },
      mockCtx()
    );
    expect(result).toContain("Error");
    expect(result).toContain("category");
  });

  it("works with all valid categories", async () => {
    const store = new FileMemoryStore(filePath);
    const tool = createRememberTool(store);

    for (const cat of ["preference", "project", "summary"]) {
      const result = await tool.execute(
        { key: `key-${cat}`, value: "v", category: cat },
        mockCtx()
      );
      expect(result).toContain("Remembered");
    }
  });
});

// ---------------------------------------------------------------------------
// recall tool
// ---------------------------------------------------------------------------
describe("recall tool", () => {
  let tmpDir: string;
  let filePath: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `recall-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    filePath = join(tmpDir, "memory.json");
  });

  afterEach(() => {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("searches and returns matching memories", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("user-language", "TypeScript", "preference", ["lang"]);
    await store.set("project-framework", "React", "project", ["frontend"]);

    const tool = createRecallTool(store);
    const result = await tool.execute({ query: "TypeScript" }, mockCtx());

    expect(result).toContain("Found 1 memories");
    expect(result).toContain("user-language");
    expect(result).toContain("TypeScript");
  });

  it("returns no-match message when nothing found", async () => {
    const store = new FileMemoryStore(filePath);
    const tool = createRecallTool(store);

    const result = await tool.execute({ query: "nonexistent" }, mockCtx());
    expect(result).toContain("No memories found");
  });

  it("filters results by category", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("key1", "shared value", "preference");
    await store.set("key2", "shared value", "project");

    const tool = createRecallTool(store);
    const result = await tool.execute({ query: "shared", category: "project" }, mockCtx());

    expect(result).toContain("Found 1 memories");
    expect(result).toContain("key2");
    expect(result).not.toContain("key1");
  });

  it("returns error when no query provided", async () => {
    const store = new FileMemoryStore(filePath);
    const tool = createRecallTool(store);

    const result = await tool.execute({}, mockCtx());
    expect(result).toContain("Error");
    expect(result).toContain("query");
  });

  it("formats output with tags and update time", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("my-key", "my-value", "preference", ["tag-a", "tag-b"]);

    const tool = createRecallTool(store);
    const result = await tool.execute({ query: "my-key" }, mockCtx());

    expect(result).toContain("tag-a, tag-b");
    expect(result).toContain("Updated:");
  });

  it("shows 'none' when entry has no tags", async () => {
    const store = new FileMemoryStore(filePath);
    await store.set("no-tags", "value", "preference");

    const tool = createRecallTool(store);
    const result = await tool.execute({ query: "no-tags" }, mockCtx());

    expect(result).toContain("Tags: none");
  });
});
