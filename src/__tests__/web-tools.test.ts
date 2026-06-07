import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { TavilySearchProvider, createWebSearchTool } from "../tools/web-search.js";
import { createWebFetchTool } from "../tools/web-fetch.js";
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
// TavilySearchProvider
// ---------------------------------------------------------------------------
describe("TavilySearchProvider", () => {
  const originalFetch = globalThis.fetch;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("throws when no API key is provided", () => {
    expect(() => new TavilySearchProvider("")).toThrow("API key is required");
  });

  it("returns search results on success", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          results: [
            { title: "Result 1", url: "https://example.com/1", content: "Snippet 1" },
            { title: "Result 2", url: "https://example.com/2", content: "Snippet 2" },
          ],
        }),
        { status: 200 }
      )
    );

    const provider = new TavilySearchProvider("test-key");
    const results = await provider.search("test query");

    expect(results).toHaveLength(2);
    expect(results[0].title).toBe("Result 1");
    expect(results[0].url).toBe("https://example.com/1");
    expect(results[0].snippet).toBe("Snippet 1");
  });

  it("sends correct request body", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ results: [] }), { status: 200 })
    );

    const provider = new TavilySearchProvider("my-key");
    await provider.search("hello world", { maxResults: 3 });

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://api.tavily.com/search");
    expect(init!.method).toBe("POST");

    const body = JSON.parse(init!.body as string);
    expect(body.api_key).toBe("my-key");
    expect(body.query).toBe("hello world");
    expect(body.max_results).toBe(3);
    expect(body.search_depth).toBe("basic");
  });

  it("uses default maxResults of 5", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ results: [] }), { status: 200 })
    );

    const provider = new TavilySearchProvider("key");
    await provider.search("q");

    const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
    expect(body.max_results).toBe(5);
  });

  it("throws on API error response", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response("Unauthorized", { status: 401 })
    );

    const provider = new TavilySearchProvider("bad-key");
    await expect(provider.search("query")).rejects.toThrow("Tavily API error (401)");
  });

  it("throws on network timeout", async () => {
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    fetchSpy.mockRejectedValueOnce(abortError);

    const provider = new TavilySearchProvider("key");
    await expect(provider.search("query")).rejects.toThrow("timed out");
  });

  it("returns empty array when results is missing", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({}), { status: 200 })
    );

    const provider = new TavilySearchProvider("key");
    const results = await provider.search("query");
    expect(results).toEqual([]);
  });

  it("truncates long snippets to 200 characters", async () => {
    const longContent = "x".repeat(500);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          results: [{ title: "T", url: "https://example.com", content: longContent }],
        }),
        { status: 200 }
      )
    );

    const provider = new TavilySearchProvider("key");
    const results = await provider.search("query");

    expect(results[0].snippet).toHaveLength(200);
  });

  it("handles missing fields in results gracefully", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          results: [{ title: null, url: null, content: null }],
        }),
        { status: 200 }
      )
    );

    const provider = new TavilySearchProvider("key");
    const results = await provider.search("query");

    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("(no title)");
    expect(results[0].url).toBe("");
    expect(results[0].snippet).toBe("");
  });

  it("has correct provider name", () => {
    const provider = new TavilySearchProvider("key");
    expect(provider.name).toBe("tavily");
  });
});

// ---------------------------------------------------------------------------
// createWebSearchTool (tool wrapper)
// ---------------------------------------------------------------------------
describe("createWebSearchTool", () => {
  it("formats results into readable text", async () => {
    const mockProvider = {
      name: "mock",
      search: vi.fn().mockResolvedValue([
        { title: "Title 1", url: "https://a.com", snippet: "Snip 1" },
        { title: "Title 2", url: "https://b.com", snippet: "Snip 2" },
      ]),
    };

    const tool = createWebSearchTool(mockProvider);
    const result = await tool.execute({ query: "test" }, mockCtx());

    expect(result).toContain('Search results for "test"');
    expect(result).toContain("Title 1");
    expect(result).toContain("https://a.com");
    expect(result).toContain("Snip 1");
  });

  it("returns no-results message when empty", async () => {
    const mockProvider = {
      name: "mock",
      search: vi.fn().mockResolvedValue([]),
    };

    const tool = createWebSearchTool(mockProvider);
    const result = await tool.execute({ query: "nothing" }, mockCtx());
    expect(result).toContain("No results found");
  });

  it("returns error when no query provided", async () => {
    const mockProvider = { name: "mock", search: vi.fn() };
    const tool = createWebSearchTool(mockProvider);

    const result = await tool.execute({}, mockCtx());
    expect(result).toContain("Error");
    expect(result).toContain("query");
  });

  it("returns error message on provider failure", async () => {
    const mockProvider = {
      name: "mock",
      search: vi.fn().mockRejectedValue(new Error("API down")),
    };

    const tool = createWebSearchTool(mockProvider);
    const result = await tool.execute({ query: "test" }, mockCtx());
    expect(result).toContain("Error");
    expect(result).toContain("API down");
  });

  it("passes max_results to provider", async () => {
    const mockProvider = {
      name: "mock",
      search: vi.fn().mockResolvedValue([]),
    };

    const tool = createWebSearchTool(mockProvider);
    await tool.execute({ query: "test", max_results: 3 }, mockCtx());

    expect(mockProvider.search).toHaveBeenCalledWith("test", { maxResults: 3 });
  });
});

// ---------------------------------------------------------------------------
// createWebFetchTool
// ---------------------------------------------------------------------------
describe("createWebFetchTool", () => {
  const originalFetch = globalThis.fetch;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("fetches webpage and extracts text from HTML", async () => {
    const html = "<html><body><h1>Hello</h1><p>World</p></body></html>";
    fetchSpy.mockResolvedValueOnce(
      new Response(html, {
        status: 200,
        headers: { "content-type": "text/html" },
      })
    );

    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "https://example.com" }, mockCtx());

    expect(result).toContain("Webpage content from https://example.com");
    expect(result).toContain("Hello");
    expect(result).toContain("World");
  });

  it("strips script and style tags", async () => {
    const html = '<html><head><style>body{color:red}</style></head><body><script>var x=1;</script><p>Text</p></body></html>';
    fetchSpy.mockResolvedValueOnce(
      new Response(html, { status: 200, headers: { "content-type": "text/html" } })
    );

    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "https://example.com" }, mockCtx());

    expect(result).toContain("Text");
    expect(result).not.toContain("color:red");
    expect(result).not.toContain("var x=1");
  });

  it("decodes HTML entities", async () => {
    const html = "<p>&amp; &lt; &gt; &quot; &#39; &nbsp;</p>";
    fetchSpy.mockResolvedValueOnce(
      new Response(html, { status: 200, headers: { "content-type": "text/html" } })
    );

    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "https://example.com" }, mockCtx());

    expect(result).toContain("&");
    expect(result).toContain("<");
    expect(result).toContain(">");
    expect(result).toContain('"');
    expect(result).toContain("'");
  });

  it("truncates content when exceeding max_length", async () => {
    const longText = "x".repeat(20000);
    const html = `<p>${longText}</p>`;
    fetchSpy.mockResolvedValueOnce(
      new Response(html, { status: 200, headers: { "content-type": "text/html" } })
    );

    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "https://example.com", max_length: 500 }, mockCtx());

    expect(result).toContain("truncated to 500 characters");
    expect(result).toContain("[Content truncated...]");
  });

  it("returns error for invalid URL", async () => {
    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "not-a-url" }, mockCtx());

    expect(result).toContain("Error");
    expect(result).toContain("Invalid URL");
  });

  it("returns error when no URL provided", async () => {
    const tool = createWebFetchTool();
    const result = await tool.execute({}, mockCtx());

    expect(result).toContain("Error");
    expect(result).toContain("'url' parameter is required");
  });

  it("returns error on HTTP error status", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response("Not Found", { status: 404, statusText: "Not Found" })
    );

    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "https://example.com/missing" }, mockCtx());

    expect(result).toContain("Error");
    expect(result).toContain("404");
  });

  it("rejects PDF content", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response("pdf-data", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      })
    );

    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "https://example.com/doc.pdf" }, mockCtx());

    expect(result).toContain("Error");
    expect(result).toContain("PDF");
  });

  it("rejects image content", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response("image-data", {
        status: 200,
        headers: { "content-type": "image/png" },
      })
    );

    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "https://example.com/img.png" }, mockCtx());

    expect(result).toContain("Error");
    expect(result).toContain("image");
  });

  it("returns timeout error on abort", async () => {
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    fetchSpy.mockRejectedValueOnce(abortError);

    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "https://example.com" }, mockCtx());

    expect(result).toContain("Error");
    expect(result).toContain("timed out");
  });

  it("returns error for non-Error thrown values", async () => {
    fetchSpy.mockRejectedValueOnce("string error");

    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "https://example.com" }, mockCtx());

    expect(result).toContain("Error");
    expect(result).toContain("string error");
  });

  it("returns error when page has no text content", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response("<html><body></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })
    );

    const tool = createWebFetchTool();
    const result = await tool.execute({ url: "https://example.com" }, mockCtx());

    expect(result).toContain("Error");
    expect(result).toContain("No text content");
  });
});
