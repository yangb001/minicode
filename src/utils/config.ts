import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { existsSync } from "node:fs";

export interface AgentConfig {
  provider: "openai";
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  maxToolRounds: number;
}

const DEFAULT_CONFIG: AgentConfig = {
  provider: "openai",
  apiKey: "",
  baseUrl: "https://api.openai.com/v1",
  defaultModel: "gpt-4o",
  maxToolRounds: 20,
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
