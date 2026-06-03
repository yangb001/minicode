import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { MemoryStore, MemoryEntry, MemoryCategory } from "./store.js";

/**
 * 基于 JSON 文件的记忆存储实现
 */
export class FileMemoryStore implements MemoryStore {
  private filePath: string;
  private entries: Map<string, MemoryEntry> = new Map();
  private loaded = false;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  /**
   * 确保数据已加载
   */
  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;

    try {
      if (existsSync(this.filePath)) {
        const data = await readFile(this.filePath, "utf-8");
        const entries = JSON.parse(data) as MemoryEntry[];
        for (const entry of entries) {
          this.entries.set(entry.key, entry);
        }
      }
    } catch {
      // 文件不存在或格式错误，使用空数据
    }

    this.loaded = true;
  }

  /**
   * 保存到文件
   */
  private async save(): Promise<void> {
    const dir = dirname(this.filePath);
    await mkdir(dir, { recursive: true });

    const entries = Array.from(this.entries.values());
    await writeFile(this.filePath, JSON.stringify(entries, null, 2), "utf-8");
  }

  async get(key: string): Promise<MemoryEntry | null> {
    await this.ensureLoaded();
    return this.entries.get(key) ?? null;
  }

  async set(
    key: string,
    value: string,
    category: MemoryCategory,
    tags: string[] = []
  ): Promise<void> {
    await this.ensureLoaded();

    const now = new Date().toISOString();
    const existing = this.entries.get(key);

    if (existing) {
      existing.value = value;
      existing.category = category;
      existing.updatedAt = now;
      existing.tags = tags;
    } else {
      this.entries.set(key, {
        id: randomUUID(),
        category,
        key,
        value,
        createdAt: now,
        updatedAt: now,
        tags,
      });
    }

    await this.save();
  }

  async delete(key: string): Promise<void> {
    await this.ensureLoaded();
    this.entries.delete(key);
    await this.save();
  }

  async list(category?: MemoryCategory): Promise<MemoryEntry[]> {
    await this.ensureLoaded();

    const entries = Array.from(this.entries.values());
    if (category) {
      return entries.filter((e) => e.category === category);
    }
    return entries;
  }

  async search(query: string): Promise<MemoryEntry[]> {
    await this.ensureLoaded();

    const lowerQuery = query.toLowerCase();
    const entries = Array.from(this.entries.values());

    return entries.filter(
      (e) =>
        e.key.toLowerCase().includes(lowerQuery) ||
        e.value.toLowerCase().includes(lowerQuery) ||
        e.tags.some((t) => t.toLowerCase().includes(lowerQuery))
    );
  }

  async clear(): Promise<void> {
    this.entries.clear();
    await this.save();
  }
}
