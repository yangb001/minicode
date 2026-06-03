import type { Tool, ToolContext } from "../tools/registry.js";
import type { MemoryStore, MemoryCategory } from "./store.js";

const VALID_CATEGORIES: MemoryCategory[] = ["preference", "project", "summary"];

/**
 * 创建记忆保存工具
 */
export function createRememberTool(store: MemoryStore): Tool {
  return {
    definition: {
      name: "remember",
      description:
        "Save information to long-term memory. Use this to remember user preferences, project knowledge, or important context that should persist across conversations.",
      parameters: {
        type: "object",
        properties: {
          key: {
            type: "string",
            description:
              "A unique key for this memory (e.g., 'user-preferred-language', 'project-framework')",
          },
          value: {
            type: "string",
            description: "The information to remember",
          },
          category: {
            type: "string",
            description:
              "Category: 'preference' (user preferences), 'project' (project knowledge), or 'summary' (conversation summary)",
          },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Optional tags for easier searching",
          },
        },
        required: ["key", "value", "category"],
      },
    },
    async execute(args, _ctx: ToolContext) {
      const key = args.key as string;
      const value = args.value as string;
      const category = args.category as string;
      const tags = (args.tags as string[]) ?? [];

      if (!key) return "Error: No key provided.";
      if (!value) return "Error: No value provided.";
      if (!VALID_CATEGORIES.includes(category as MemoryCategory)) {
        return "Error: Invalid category. Must be 'preference', 'project', or 'summary'.";
      }

      try {
        await store.set(key, value, category as MemoryCategory, tags);
        return `Remembered: "${key}" (${category})`;
      } catch (err) {
        return `Error saving memory: ${err instanceof Error ? err.message : String(err)}`;
      }
    },
  };
}

/**
 * 创建记忆回忆工具
 */
export function createRecallTool(store: MemoryStore): Tool {
  return {
    definition: {
      name: "recall",
      description:
        "Search and retrieve information from long-term memory. Use this to recall user preferences, project knowledge, or previous context.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search query (searches keys, values, and tags)",
          },
          category: {
            type: "string",
            description:
              "Optional: filter by category ('preference', 'project', 'summary')",
          },
        },
        required: ["query"],
      },
    },
    async execute(args, _ctx: ToolContext) {
      const query = args.query as string;
      const category = args.category as string | undefined;

      if (!query) return "Error: No query provided.";

      try {
        let results = await store.search(query);

        if (category) {
          results = results.filter((r) => r.category === category);
        }

        if (results.length === 0) {
          return `No memories found matching "${query}"`;
        }

        const formatted = results
          .map(
            (r) =>
              `**${r.key}** (${r.category})\n${r.value}\nTags: ${r.tags.join(", ") || "none"}\nUpdated: ${r.updatedAt}`
          )
          .join("\n\n");

        return `Found ${results.length} memories:\n\n${formatted}`;
      } catch (err) {
        return `Error searching memories: ${err instanceof Error ? err.message : String(err)}`;
      }
    },
  };
}
