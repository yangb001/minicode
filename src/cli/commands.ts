import type { Agent } from "../agent/loop.js";
import type { ToolContext } from "../tools/registry.js";
import type { MemoryStore } from "../memory/store.js";

/**
 * Slash 命令接口
 */
export interface SlashCommand {
  name: string;
  description: string;
  usage: string;
  execute(args: string, agent: Agent, ctx: ToolContext): Promise<void>;
}

/**
 * 命令注册表
 */
const commands = new Map<string, SlashCommand>();

/**
 * 注册命令
 */
export function registerCommand(cmd: SlashCommand): void {
  commands.set(cmd.name, cmd);
}

/**
 * 获取命令
 */
export function getCommand(name: string): SlashCommand | undefined {
  return commands.get(name);
}

/**
 * 获取所有命令
 */
export function getAllCommands(): SlashCommand[] {
  return Array.from(commands.values());
}

// ── 内置命令注册 ──────────────────────────────────────────────────────────────

/**
 * /test 命令 - 运行项目测试并分析结果
 */
registerCommand({
  name: "test",
  description: "Run project tests and analyze results",
  usage: "/test [command]",
  async execute(args, agent, ctx) {
    const testCmd = args || "npm test";
    await agent.run(`Run the following test command and analyze the results:\n\n\`\`\`\n${testCmd}\n\`\`\`\n\nReport any failures and suggest fixes.`, ctx);
  },
});

/**
 * /commit 命令 - 生成 commit message 并提交变更
 */
registerCommand({
  name: "commit",
  description: "Generate commit message and commit changes",
  usage: "/commit",
  async execute(_args, agent, ctx) {
    await agent.run(`Analyze the current git changes (run 'git diff --staged' and 'git status'), then generate a conventional commit message and commit the staged changes. Follow the Conventional Commits specification.`, ctx);
  },
});

/**
 * /review 命令 - 审查未提交的代码变更
 */
registerCommand({
  name: "review",
  description: "Review uncommitted code changes",
  usage: "/review",
  async execute(_args, agent, ctx) {
    await agent.run(`Review the current uncommitted changes (run 'git diff' and 'git diff --staged'). Analyze the code for:\n1. Potential bugs\n2. Code style issues\n3. Performance concerns\n4. Security issues\n\nProvide specific, actionable feedback.`, ctx);
  },
});

/**
 * /explain 命令 - 解释代码
 */
registerCommand({
  name: "explain",
  description: "Explain code in the current directory or specified file",
  usage: "/explain [file or directory]",
  async execute(args, agent, ctx) {
    const target = args || ".";
    await agent.run(`Explain the code in ${target}. Provide:\n1. Overview of what the code does\n2. Key components and their responsibilities\n3. How they work together\n4. Any notable patterns or design decisions`, ctx);
  },
});

/**
 * 注册记忆管理命令
 */
export function registerMemoryCommands(store: MemoryStore): void {
  registerCommand({
    name: "memory",
    description: "Manage long-term memory",
    usage: "/memory [list|clear]",
    async execute(args, _agent, _ctx) {
      const subcommand = args || "list";

      switch (subcommand) {
        case "list": {
          const entries = await store.list();
          if (entries.length === 0) {
            console.log("No memories stored.");
            return;
          }
          console.log(`\n--- Memories (${entries.length}) ---`);
          for (const entry of entries) {
            console.log(`\n[${entry.category}] ${entry.key}`);
            console.log(`  ${entry.value}`);
            if (entry.tags.length > 0) {
              console.log(`  Tags: ${entry.tags.join(", ")}`);
            }
          }
          console.log("\n-------------------\n");
          break;
        }
        case "clear": {
          await store.clear();
          console.log("All memories cleared.");
          break;
        }
        default:
          console.log("Usage: /memory [list|clear]");
      }
    },
  });
}
