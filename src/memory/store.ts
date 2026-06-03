/**
 * 记忆条目类别
 */
export type MemoryCategory = "preference" | "project" | "summary";

/**
 * 记忆条目
 */
export interface MemoryEntry {
  id: string;
  category: MemoryCategory;
  key: string;
  value: string;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
  tags: string[];
}

/**
 * 记忆存储接口
 */
export interface MemoryStore {
  get(key: string): Promise<MemoryEntry | null>;
  set(key: string, value: string, category: MemoryCategory, tags?: string[]): Promise<void>;
  delete(key: string): Promise<void>;
  list(category?: MemoryCategory): Promise<MemoryEntry[]>;
  search(query: string): Promise<MemoryEntry[]>;
  clear(): Promise<void>;
}
