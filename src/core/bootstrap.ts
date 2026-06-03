import { resolve } from "node:path";
import type { AgentConfig } from "../utils/config.js";
import { loadConfig } from "../utils/config.js";
import { OpenAIProvider } from "../llm/openai.js";
import { FileMemoryStore } from "../memory/file-store.js";
import { buildSystemPrompt } from "../agent/prompt-builder.js";
import { createToolRegistry } from "./tool-factory.js";
import type { SessionConfig } from "./session.js";

/**
 * 应用上下文
 */
export interface AppContext {
  config: AgentConfig;
  sessionConfig: SessionConfig;
  memoryStore: FileMemoryStore | null;
  provider: OpenAIProvider;
}

/**
 * 引导应用启动
 *
 * 负责：
 * 1. 加载配置
 * 2. 创建 Provider
 * 3. 初始化记忆存储
 * 4. 创建工具注册中心
 * 5. 构建系统提示词
 */
export async function bootstrap(cwd: string = process.cwd()): Promise<AppContext> {
  // 1. 加载配置
  const config = await loadConfig();

  // 2. 创建 Provider
  const provider = new OpenAIProvider({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    defaultModel: config.defaultModel,
  });

  // 3. 初始化记忆存储
  let memoryStore: FileMemoryStore | null = null;
  if (config.memoryEnabled !== false) {
    const memoryPath = config.memoryPath
      ?? resolve(process.env.HOME ?? process.env.USERPROFILE ?? ".", ".minicode", "memory.json");
    memoryStore = new FileMemoryStore(memoryPath);
  }

  // 4. 创建工具注册中心
  const toolRegistry = await createToolRegistry(config, memoryStore ?? undefined);

  // 5. 构建系统提示词
  const systemPrompt = await buildSystemPrompt(cwd, config.systemPrompt);

  return {
    config,
    sessionConfig: {
      provider,
      toolRegistry,
      systemPrompt,
      maxToolRounds: config.maxToolRounds,
    },
    memoryStore,
    provider,
  };
}
