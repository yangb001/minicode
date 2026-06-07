import type { Tool } from "./registry.js";

/**
 * Search result returned by a search provider.
 */
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/**
 * Options for a search query.
 */
export interface SearchOptions {
  maxResults?: number;
  language?: string;
}

/**
 * Abstraction over different web search backends.
 */
export interface SearchProvider {
  name: string;
  search(query: string, options?: SearchOptions): Promise<SearchResult[]>;
}

// ── Tavily ──────────────────────────────────────────────────────────────────

/**
 * Tavily search provider.
 *
 * API docs: https://docs.tavily.com
 * Requires a Tavily API key (https://tavily.com).
 */
export class TavilySearchProvider implements SearchProvider {
  readonly name = "tavily";
  private apiKey: string;

  constructor(apiKey: string) {
    if (!apiKey) {
      throw new Error("Tavily API key is required.");
    }
    this.apiKey = apiKey;
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult[]> {
    const maxResults = options?.maxResults ?? 5;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);

    try {
      const response = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          api_key: this.apiKey,
          query,
          max_results: maxResults,
          search_depth: "basic",
          include_answer: false,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Tavily API error (${response.status}): ${text}`);
      }

      const data = (await response.json()) as {
        results: Array<{ title: string; url: string; content: string }>;
      };

      if (!data.results || !Array.isArray(data.results)) {
        return [];
      }

      return data.results.map((r) => ({
        title: r.title ?? "(no title)",
        url: r.url ?? "",
        snippet: (r.content ?? "").slice(0, 200),
      }));
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error("Tavily API request timed out after 15 seconds.");
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }
}

// ── Tool factory ────────────────────────────────────────────────────────────

/**
 * Create the `search_web` tool backed by the given search provider.
 */
export function createWebSearchTool(provider: SearchProvider): Tool {
  return {
    definition: {
      name: "search_web",
      description:
        "Search the web for information. Returns titles, URLs, and snippets. Useful for finding documentation, examples, or answers to questions.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The search query",
          },
          max_results: {
            type: "number",
            description: "Maximum number of results to return (default 5)",
          },
        },
        required: ["query"],
      },
    },
    async execute(args, _ctx) {
      const query = args.query as string;
      if (!query) return "Error: The 'query' parameter is required for search_web. Example: {\"query\": \"TypeScript best practices\"}.";

      const maxResults = (args.max_results as number) ?? 5;

      try {
        const results = await provider.search(query, { maxResults });

        if (results.length === 0) {
          return `No results found for "${query}"`;
        }

        const formatted = results
          .map(
            (r, i) =>
              `${i + 1}. **${r.title}**\n   ${r.url}\n   ${r.snippet}`
          )
          .join("\n\n");

        return `Search results for "${query}":\n\n${formatted}`;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return `Error searching: ${message}`;
      }
    },
  };
}
