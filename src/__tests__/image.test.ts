import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createReadImageTool, createFetchImageTool } from "../tools/image.js";
import type { ToolContext } from "../tools/registry.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function mockCtx(cwd: string): ToolContext {
  return {
    cwd,
    permissionMode: "confirm",
    confirm: async () => true,
  };
}

// ---------------------------------------------------------------------------
// createReadImageTool
// ---------------------------------------------------------------------------
describe("createReadImageTool", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `img-read-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reads a valid PNG image and returns base64", async () => {
    // Create a minimal PNG file (8-byte signature + minimal IHDR chunk)
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const fakePng = Buffer.alloc(64);
    pngSignature.copy(fakePng);
    writeFileSync(join(tmpDir, "test.png"), fakePng);

    const tool = createReadImageTool();
    const result = await tool.execute({ path: "test.png" }, mockCtx(tmpDir));

    const parsed = JSON.parse(result);
    expect(parsed.type).toBe("image");
    expect(parsed.source.type).toBe("base64");
    expect(parsed.source.media_type).toBe("image/png");
    expect(parsed.source.data).toBeDefined();
    expect(parsed.data_url).toMatch(/^data:image\/png;base64,/);
    expect(parsed.file_size).toBe(64);
  });

  it("reads a valid JPG image", async () => {
    // JPEG starts with FF D8 FF
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    writeFileSync(join(tmpDir, "test.jpg"), fakeJpg);

    const tool = createReadImageTool();
    const result = await tool.execute({ path: "test.jpg" }, mockCtx(tmpDir));

    const parsed = JSON.parse(result);
    expect(parsed.source.media_type).toBe("image/jpeg");
  });

  it("reads a .jpeg extension", async () => {
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    writeFileSync(join(tmpDir, "test.jpeg"), fakeJpeg);

    const tool = createReadImageTool();
    const result = await tool.execute({ path: "test.jpeg" }, mockCtx(tmpDir));

    const parsed = JSON.parse(result);
    expect(parsed.source.media_type).toBe("image/jpeg");
  });

  it("reads a .gif image", async () => {
    const fakeGif = Buffer.from("GIF89a");
    writeFileSync(join(tmpDir, "test.gif"), fakeGif);

    const tool = createReadImageTool();
    const result = await tool.execute({ path: "test.gif" }, mockCtx(tmpDir));

    const parsed = JSON.parse(result);
    expect(parsed.source.media_type).toBe("image/gif");
  });

  it("reads a .webp image", async () => {
    const fakeWebp = Buffer.alloc(16);
    writeFileSync(join(tmpDir, "test.webp"), fakeWebp);

    const tool = createReadImageTool();
    const result = await tool.execute({ path: "test.webp" }, mockCtx(tmpDir));

    const parsed = JSON.parse(result);
    expect(parsed.source.media_type).toBe("image/webp");
  });

  it("reads a .bmp image", async () => {
    const fakeBmp = Buffer.alloc(16);
    writeFileSync(join(tmpDir, "test.bmp"), fakeBmp);

    const tool = createReadImageTool();
    const result = await tool.execute({ path: "test.bmp" }, mockCtx(tmpDir));

    const parsed = JSON.parse(result);
    expect(parsed.source.media_type).toBe("image/bmp");
  });

  it("rejects unsupported file format", async () => {
    writeFileSync(join(tmpDir, "test.txt"), "not an image");

    const tool = createReadImageTool();
    const result = await tool.execute({ path: "test.txt" }, mockCtx(tmpDir));

    expect(result).toContain("Error");
    expect(result).toContain("Unsupported image format");
    expect(result).toContain(".txt");
  });

  it("rejects .svg format", async () => {
    writeFileSync(join(tmpDir, "test.svg"), "<svg></svg>");

    const tool = createReadImageTool();
    const result = await tool.execute({ path: "test.svg" }, mockCtx(tmpDir));

    expect(result).toContain("Error");
    expect(result).toContain("Unsupported");
  });

  it("returns error when file does not exist", async () => {
    const tool = createReadImageTool();
    const result = await tool.execute({ path: "nonexistent.png" }, mockCtx(tmpDir));

    expect(result).toContain("Error");
    expect(result).toContain("reading image");
  });

  it("returns error when no path provided", async () => {
    const tool = createReadImageTool();
    const result = await tool.execute({}, mockCtx(tmpDir));

    expect(result).toContain("Error");
    expect(result).toContain("'path' parameter is required");
  });

  it("rejects path traversal", async () => {
    const tool = createReadImageTool();
    // safePath throws before the try/catch in execute, so the error propagates
    await expect(
      tool.execute({ path: "../../etc/passwd.png" }, mockCtx(tmpDir))
    ).rejects.toThrow(/outside the allowed directory/);
  });
});

// ---------------------------------------------------------------------------
// createFetchImageTool
// ---------------------------------------------------------------------------
describe("createFetchImageTool", () => {
  const originalFetch = globalThis.fetch;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("fetches an image and returns base64", async () => {
    const imageBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fetchSpy.mockResolvedValueOnce(
      new Response(imageBytes, {
        status: 200,
        headers: { "content-type": "image/png" },
      })
    );

    const tool = createFetchImageTool();
    const result = await tool.execute({ url: "https://example.com/image.png" }, mockCtx("/tmp"));

    const parsed = JSON.parse(result);
    expect(parsed.type).toBe("image");
    expect(parsed.source.type).toBe("base64");
    expect(parsed.source.media_type).toBe("image/png");
    expect(parsed.source_url).toBe("https://example.com/image.png");
    expect(parsed.data_url).toMatch(/^data:image\/png;base64,/);
    expect(parsed.file_size).toBe(imageBytes.byteLength);
  });

  it("returns error for invalid URL", async () => {
    const tool = createFetchImageTool();
    const result = await tool.execute({ url: "not-a-valid-url" }, mockCtx("/tmp"));

    expect(result).toContain("Error");
    expect(result).toContain("Invalid URL");
  });

  it("returns error when no URL provided", async () => {
    const tool = createFetchImageTool();
    const result = await tool.execute({}, mockCtx("/tmp"));

    expect(result).toContain("Error");
    expect(result).toContain("'url' parameter is required");
  });

  it("rejects non-image content type", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response("<html>not an image</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })
    );

    const tool = createFetchImageTool();
    const result = await tool.execute({ url: "https://example.com/page.html" }, mockCtx("/tmp"));

    expect(result).toContain("Error");
    expect(result).toContain("does not point to an image");
    expect(result).toContain("text/html");
  });

  it("returns error on HTTP error status", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response("Not Found", { status: 404, statusText: "Not Found" })
    );

    const tool = createFetchImageTool();
    const result = await tool.execute({ url: "https://example.com/missing.png" }, mockCtx("/tmp"));

    expect(result).toContain("Error");
    expect(result).toContain("404");
  });

  it("returns timeout error on abort", async () => {
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    fetchSpy.mockRejectedValueOnce(abortError);

    const tool = createFetchImageTool();
    const result = await tool.execute({ url: "https://example.com/image.png" }, mockCtx("/tmp"));

    expect(result).toContain("Error");
    expect(result).toContain("timed out");
  });

  it("returns error on network failure", async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError("fetch failed"));

    const tool = createFetchImageTool();
    const result = await tool.execute({ url: "https://example.com/image.png" }, mockCtx("/tmp"));

    expect(result).toContain("Error");
    expect(result).toContain("fetch failed");
  });

  it("handles non-Error thrown values", async () => {
    fetchSpy.mockRejectedValueOnce("string error");

    const tool = createFetchImageTool();
    const result = await tool.execute({ url: "https://example.com/image.png" }, mockCtx("/tmp"));

    expect(result).toContain("Error");
    expect(result).toContain("string error");
  });

  it("handles content-type with charset suffix", async () => {
    const imageBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    fetchSpy.mockResolvedValueOnce(
      new Response(imageBytes, {
        status: 200,
        headers: { "content-type": "image/jpeg; charset=binary" },
      })
    );

    const tool = createFetchImageTool();
    const result = await tool.execute({ url: "https://example.com/image.jpg" }, mockCtx("/tmp"));

    const parsed = JSON.parse(result);
    // Should strip the charset part
    expect(parsed.source.media_type).toBe("image/jpeg");
  });

  it("sends User-Agent header", async () => {
    const imageBytes = new Uint8Array([0x89, 0x50]);
    fetchSpy.mockResolvedValueOnce(
      new Response(imageBytes, {
        status: 200,
        headers: { "content-type": "image/png" },
      })
    );

    const tool = createFetchImageTool();
    await tool.execute({ url: "https://example.com/img.png" }, mockCtx("/tmp"));

    const [, init] = fetchSpy.mock.calls[0];
    expect(init!.headers).toHaveProperty("User-Agent");
    expect((init!.headers as Record<string, string>)["User-Agent"]).toContain("MiniCode");
  });
});
