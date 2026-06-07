import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { safePath } from "./filesystem.js";
import type { Tool } from "./registry.js";

/**
 * Supported image formats
 */
const SUPPORTED_EXTENSIONS = new Set([
  ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"
]);

/**
 * Image MIME type mapping
 */
const MIME_MAP: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

/**
 * Create read_image tool
 * Converts an image file to base64 for multimodal LLM calls
 */
export function createReadImageTool(): Tool {
  return {
    definition: {
      name: "read_image",
      description:
        "Read an image file and convert it to base64 format for analysis. Supports jpg, png, gif, webp, bmp formats.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "The path to the image file",
          },
        },
        required: ["path"],
      },
    },
    async execute(args, ctx) {
      const userPath = args.path as string;
      if (!userPath) return "Error: The 'path' parameter is required for read_image. Example: {\"path\": \"screenshot.png\"}.";

      const filePath = safePath(ctx.cwd, userPath);
      const ext = extname(filePath).toLowerCase();

      if (!SUPPORTED_EXTENSIONS.has(ext)) {
        return `Error: Unsupported image format "${ext}". Supported: ${Array.from(SUPPORTED_EXTENSIONS).join(", ")}`;
      }

      try {
        const buffer = await readFile(filePath);
        const base64 = buffer.toString("base64");
        const mime = MIME_MAP[ext] ?? "image/jpeg";
        const dataUrl = `data:${mime};base64,${base64}`;

        return JSON.stringify({
          type: "image",
          source: {
            type: "base64",
            media_type: mime,
            data: base64,
          },
          data_url: dataUrl,
          file_path: filePath,
          file_size: buffer.length,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return `Error reading image: ${message}`;
      }
    },
  };
}

/**
 * Create fetch_image tool
 * Fetches an image from a URL and converts it to base64
 */
export function createFetchImageTool(): Tool {
  return {
    definition: {
      name: "fetch_image",
      description:
        "Fetch an image from a URL and convert it to base64 format for analysis.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The URL of the image to fetch",
          },
        },
        required: ["url"],
      },
    },
    async execute(args, _ctx) {
      const url = args.url as string;
      if (!url) return "Error: The 'url' parameter is required for fetch_image. Example: {\"url\": \"https://example.com/image.png\"}.";

      // Validate URL format
      try {
        new URL(url);
      } catch {
        return `Error: Invalid URL format: "${url}"`;
      }

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);

        let response: Response;
        try {
          response = await fetch(url, {
            signal: controller.signal,
            headers: {
              "User-Agent": "MiniCode/1.0 (AI Coding Assistant)",
            },
          });
        } finally {
          clearTimeout(timeout);
        }

        if (!response.ok) {
          return `Error: HTTP ${response.status} ${response.statusText}`;
        }

        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.startsWith("image/")) {
          return `Error: URL does not point to an image (Content-Type: ${contentType})`;
        }

        const buffer = await response.arrayBuffer();
        const base64 = Buffer.from(buffer).toString("base64");
        const mime = contentType.split(";")[0];

        return JSON.stringify({
          type: "image",
          source: {
            type: "base64",
            media_type: mime,
            data: base64,
          },
          data_url: `data:${mime};base64,${base64}`,
          source_url: url,
          file_size: buffer.byteLength,
        });
      } catch (err) {
        if (err instanceof Error) {
          if (err.name === "AbortError") {
            return "Error: Request timed out after 15s";
          }
          return `Error fetching image: ${err.message}`;
        }
        return `Error fetching image: ${String(err)}`;
      }
    },
  };
}
