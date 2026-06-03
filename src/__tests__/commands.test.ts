import { describe, it, expect, vi } from "vitest";
import {
  registerCommand,
  getCommand,
  getAllCommands,
} from "../cli/commands.js";
import type { SlashCommand } from "../cli/commands.js";
import type { Agent } from "../agent/loop.js";
import type { ToolContext } from "../tools/registry.js";

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------
function mockCommand(overrides?: Partial<SlashCommand>): SlashCommand {
  return {
    name: "test-cmd",
    description: "A test command",
    usage: "/test-cmd",
    execute: vi.fn(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Command registration
// ---------------------------------------------------------------------------
describe("command registration", () => {
  it("registerCommand adds a command", () => {
    const cmd = mockCommand({ name: "my-cmd" });
    registerCommand(cmd);

    const found = getCommand("my-cmd");
    expect(found).toBe(cmd);
  });

  it("getCommand returns undefined for unknown command", () => {
    const found = getCommand("nonexistent-command-xyz");
    expect(found).toBeUndefined();
  });

  it("getAllCommands returns all registered commands", () => {
    const before = getAllCommands();
    const beforeCount = before.length;

    registerCommand(mockCommand({ name: "unique-cmd-1" }));
    registerCommand(mockCommand({ name: "unique-cmd-2" }));

    const after = getAllCommands();
    expect(after.length).toBe(beforeCount + 2);
  });

  it("overwrites command with same name", () => {
    const first = mockCommand({ name: "overwrite-cmd", description: "first" });
    const second = mockCommand({ name: "overwrite-cmd", description: "second" });

    registerCommand(first);
    registerCommand(second);

    const found = getCommand("overwrite-cmd");
    expect(found).toBe(second);
    expect(found!.description).toBe("second");
  });
});

// ---------------------------------------------------------------------------
// Built-in commands
// ---------------------------------------------------------------------------
describe("built-in commands", () => {
  it("'test' command is registered", () => {
    const cmd = getCommand("test");
    expect(cmd).toBeDefined();
    expect(cmd!.name).toBe("test");
    expect(cmd!.description).toContain("test");
    expect(cmd!.usage).toBe("/test [command]");
  });

  it("'commit' command is registered", () => {
    const cmd = getCommand("commit");
    expect(cmd).toBeDefined();
    expect(cmd!.name).toBe("commit");
    expect(cmd!.description).toContain("commit");
    expect(cmd!.usage).toBe("/commit");
  });

  it("'review' command is registered", () => {
    const cmd = getCommand("review");
    expect(cmd).toBeDefined();
    expect(cmd!.name).toBe("review");
    expect(cmd!.description).toContain("Review");
    expect(cmd!.usage).toBe("/review");
  });

  it("'explain' command is registered", () => {
    const cmd = getCommand("explain");
    expect(cmd).toBeDefined();
    expect(cmd!.name).toBe("explain");
    expect(cmd!.description).toContain("Explain");
    expect(cmd!.usage).toBe("/explain [file or directory]");
  });
});

// ---------------------------------------------------------------------------
// Built-in command execution
// ---------------------------------------------------------------------------
describe("built-in command execution", () => {
  it("'/test' command calls agent.run with test command", async () => {
    const cmd = getCommand("test")!;
    const mockAgent = { run: vi.fn().mockResolvedValue("done") } as unknown as Agent;
    const ctx: ToolContext = {
      cwd: "/tmp",
      permissionMode: "confirm",
      confirm: async () => true,
    };

    await cmd.execute("", mockAgent, ctx);

    expect(mockAgent.run).toHaveBeenCalledTimes(1);
    const callArg = (mockAgent.run as any).mock.calls[0][0] as string;
    expect(callArg).toContain("npm test");
  });

  it("'/test' command uses custom command when args provided", async () => {
    const cmd = getCommand("test")!;
    const mockAgent = { run: vi.fn().mockResolvedValue("done") } as unknown as Agent;
    const ctx: ToolContext = {
      cwd: "/tmp",
      permissionMode: "confirm",
      confirm: async () => true,
    };

    await cmd.execute("pytest", mockAgent, ctx);

    const callArg = (mockAgent.run as any).mock.calls[0][0] as string;
    expect(callArg).toContain("pytest");
  });

  it("'/commit' command calls agent.run", async () => {
    const cmd = getCommand("commit")!;
    const mockAgent = { run: vi.fn().mockResolvedValue("done") } as unknown as Agent;
    const ctx: ToolContext = {
      cwd: "/tmp",
      permissionMode: "confirm",
      confirm: async () => true,
    };

    await cmd.execute("", mockAgent, ctx);

    expect(mockAgent.run).toHaveBeenCalledTimes(1);
    const callArg = (mockAgent.run as any).mock.calls[0][0] as string;
    expect(callArg).toContain("git");
    expect(callArg).toContain("commit");
  });

  it("'/review' command calls agent.run", async () => {
    const cmd = getCommand("review")!;
    const mockAgent = { run: vi.fn().mockResolvedValue("done") } as unknown as Agent;
    const ctx: ToolContext = {
      cwd: "/tmp",
      permissionMode: "confirm",
      confirm: async () => true,
    };

    await cmd.execute("", mockAgent, ctx);

    expect(mockAgent.run).toHaveBeenCalledTimes(1);
    const callArg = (mockAgent.run as any).mock.calls[0][0] as string;
    expect(callArg).toContain("Review");
    expect(callArg).toContain("git diff");
  });

  it("'/explain' command calls agent.run with target", async () => {
    const cmd = getCommand("explain")!;
    const mockAgent = { run: vi.fn().mockResolvedValue("done") } as unknown as Agent;
    const ctx: ToolContext = {
      cwd: "/tmp",
      permissionMode: "confirm",
      confirm: async () => true,
    };

    await cmd.execute("src/main.ts", mockAgent, ctx);

    const callArg = (mockAgent.run as any).mock.calls[0][0] as string;
    expect(callArg).toContain("src/main.ts");
  });

  it("'/explain' command defaults to '.' when no args", async () => {
    const cmd = getCommand("explain")!;
    const mockAgent = { run: vi.fn().mockResolvedValue("done") } as unknown as Agent;
    const ctx: ToolContext = {
      cwd: "/tmp",
      permissionMode: "confirm",
      confirm: async () => true,
    };

    await cmd.execute("", mockAgent, ctx);

    const callArg = (mockAgent.run as any).mock.calls[0][0] as string;
    expect(callArg).toContain(".");
  });
});

// ---------------------------------------------------------------------------
// registerMemoryCommands
// ---------------------------------------------------------------------------
describe("registerMemoryCommands", () => {
  it("registers the '/memory' command", async () => {
    const { registerMemoryCommands } = await import("../cli/commands.js");
    const mockStore = {
      list: vi.fn().mockResolvedValue([]),
      clear: vi.fn().mockResolvedValue(undefined),
      get: vi.fn(),
      set: vi.fn(),
      delete: vi.fn(),
      search: vi.fn(),
    };

    registerMemoryCommands(mockStore as any);

    const cmd = getCommand("memory");
    expect(cmd).toBeDefined();
    expect(cmd!.name).toBe("memory");
    expect(cmd!.usage).toBe("/memory [list|clear]");
  });

  it("'/memory list' lists entries", async () => {
    const { registerMemoryCommands } = await import("../cli/commands.js");
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const mockStore = {
      list: vi.fn().mockResolvedValue([
        {
          key: "test-key",
          category: "preference",
          value: "test-value",
          tags: ["tag1"],
        },
      ]),
      clear: vi.fn(),
      get: vi.fn(),
      set: vi.fn(),
      delete: vi.fn(),
      search: vi.fn(),
    };

    registerMemoryCommands(mockStore as any);
    const cmd = getCommand("memory")!;

    const mockAgent = {} as Agent;
    const ctx: ToolContext = {
      cwd: "/tmp",
      permissionMode: "confirm",
      confirm: async () => true,
    };

    await cmd.execute("list", mockAgent, ctx);

    expect(mockStore.list).toHaveBeenCalled();
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining("Memories"));
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining("test-key"));

    consoleSpy.mockRestore();
  });

  it("'/memory clear' clears all entries", async () => {
    const { registerMemoryCommands } = await import("../cli/commands.js");
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const mockStore = {
      list: vi.fn(),
      clear: vi.fn().mockResolvedValue(undefined),
      get: vi.fn(),
      set: vi.fn(),
      delete: vi.fn(),
      search: vi.fn(),
    };

    registerMemoryCommands(mockStore as any);
    const cmd = getCommand("memory")!;

    const mockAgent = {} as Agent;
    const ctx: ToolContext = {
      cwd: "/tmp",
      permissionMode: "confirm",
      confirm: async () => true,
    };

    await cmd.execute("clear", mockAgent, ctx);

    expect(mockStore.clear).toHaveBeenCalled();
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining("cleared"));

    consoleSpy.mockRestore();
  });

  it("'/memory list' shows message when no entries", async () => {
    const { registerMemoryCommands } = await import("../cli/commands.js");
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const mockStore = {
      list: vi.fn().mockResolvedValue([]),
      clear: vi.fn(),
      get: vi.fn(),
      set: vi.fn(),
      delete: vi.fn(),
      search: vi.fn(),
    };

    registerMemoryCommands(mockStore as any);
    const cmd = getCommand("memory")!;

    await cmd.execute("list", {} as Agent, {
      cwd: "/tmp",
      permissionMode: "confirm",
      confirm: async () => true,
    });

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining("No memories"));

    consoleSpy.mockRestore();
  });

  it("'/memory' with unknown subcommand shows usage", async () => {
    const { registerMemoryCommands } = await import("../cli/commands.js");
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const mockStore = {
      list: vi.fn(),
      clear: vi.fn(),
      get: vi.fn(),
      set: vi.fn(),
      delete: vi.fn(),
      search: vi.fn(),
    };

    registerMemoryCommands(mockStore as any);
    const cmd = getCommand("memory")!;

    await cmd.execute("unknown", {} as Agent, {
      cwd: "/tmp",
      permissionMode: "confirm",
      confirm: async () => true,
    });

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining("Usage"));

    consoleSpy.mockRestore();
  });
});
