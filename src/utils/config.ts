import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { existsSync } from "node:fs";
import type { PermissionMode } from "../tools/registry.js";

/**
 * 系统提示词配置
 */
export interface SystemPromptConfig {
  /** 自定义基础提示词（覆盖默认值） */
  basePrompt?: string;

  /** 是否注入项目目录结构（默认 true） */
  includeProjectStructure?: boolean;

  /** 项目结构扫描深度（默认 2） */
  projectStructureDepth?: number;

  /** 指令文件名列表，按优先级排序（默认 ["AGENT.md", "CLAUDE.md", ".agent-instructions.md"]） */
  instructionFiles?: string[];

  /** 是否注入项目指令（默认 true） */
  includeInstructions?: boolean;

  /** 额外的静态指令（追加到提示词末尾） */
  extraInstructions?: string;

  /** 项目结构最大长度（字符数），超过则截断（默认 5000） */
  maxStructureLength?: number;
}

export interface AgentConfig {
  provider: "openai";
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  maxToolRounds: number;
  /** 系统提示词配置 */
  systemPrompt?: SystemPromptConfig;
  /** 权限模式：auto / confirm / restricted（默认 "confirm"） */
  permissionMode?: PermissionMode;
  /** 搜索提供商：tavily 或 none（默认 "none"） */
  searchProvider?: "tavily" | "none";
  /** 搜索 API Key（配合 searchProvider 使用） */
  searchApiKey?: string;
  /** 是否启用长期记忆（默认 true） */
  memoryEnabled?: boolean;
  /** 记忆文件路径（默认 ~/.minicode/memory.json） */
  memoryPath?: string;
  /** 是否启用插件系统（默认 true） */
  pluginsEnabled?: boolean;
  /** 插件目录路径（默认 ~/.minicode/plugins） */
  pluginsDir?: string;
}

const DEFAULT_CONFIG: AgentConfig = {
  provider: "openai",
  apiKey: "",
  baseUrl: "https://api.openai.com/v1",
  defaultModel: "gpt-4o",
  maxToolRounds: 20,
  permissionMode: "confirm",
};

const CONFIG_PATH = resolve(
  process.env.HOME ?? process.env.USERPROFILE ?? ".",
  ".minicode",
  "config.json"
);

const ENV_MAP: Record<string, keyof AgentConfig> = {
  MINICODE_API_KEY: "apiKey",
  MINICODE_BASE_URL: "baseUrl",
  MINICODE_MODEL: "defaultModel",
  MINICODE_SEARCH_API_KEY: "searchApiKey",
};

export function validateConfig(config: AgentConfig): string[] {
  const errors: string[] = [];
  if (!config.apiKey) {
    errors.push("apiKey is empty. Set it via MINICODE_API_KEY env var or 'config set apiKey <key>'.");
  }
  try {
    new URL(config.baseUrl);
  } catch {
    errors.push(`baseUrl is not a valid URL: "${config.baseUrl}"`);
  }
  if (!config.defaultModel) {
    errors.push("defaultModel is empty.");
  }
  if (config.maxToolRounds < 1) {
    errors.push(`maxToolRounds must be >= 1, got ${config.maxToolRounds}.`);
  }
  if (config.permissionMode) {
    const validModes: PermissionMode[] = ["auto", "confirm", "restricted"];
    if (!validModes.includes(config.permissionMode)) {
      errors.push(`permissionMode must be one of: ${validModes.join(", ")}, got "${config.permissionMode}".`);
    }
  }
  return errors;
}

export async function loadConfig(): Promise<AgentConfig> {
  let fileConfig: Partial<AgentConfig> = {};
  try {
    const raw = await readFile(CONFIG_PATH, "utf-8");
    fileConfig = JSON.parse(raw) as Partial<AgentConfig>;
  } catch {
    // file doesn't exist or is invalid, use defaults
  }

  // Environment variables override file config
  const envOverrides: Partial<AgentConfig> = {};
  for (const [envKey, configKey] of Object.entries(ENV_MAP)) {
    const envVal = process.env[envKey];
    if (envVal) {
      (envOverrides as Record<string, unknown>)[configKey] = envVal;
    }
  }

  return { ...DEFAULT_CONFIG, ...fileConfig, ...envOverrides };
}

export async function saveConfig(config: Partial<AgentConfig>): Promise<void> {
  const current = await loadConfig();
  const merged = { ...current, ...config };
  await mkdir(dirname(CONFIG_PATH), { recursive: true });
  await writeFile(CONFIG_PATH, JSON.stringify(merged, null, 2), "utf-8");
}

export function getConfigPath(): string {
  return CONFIG_PATH;
}

/** Return all config keys for use by `config list` / `config get`. */
export function getConfigKeys(): (keyof AgentConfig)[] {
  return Object.keys(DEFAULT_CONFIG) as (keyof AgentConfig)[];
}
