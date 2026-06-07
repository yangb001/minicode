import type { Tool } from "./registry.js";

/**
 * 默认最大返回字符数
 */
const DEFAULT_MAX_LENGTH = 10000;

/**
 * 请求超时时间（毫秒）
 */
const REQUEST_TIMEOUT = 15000;

/**
 * 从 HTML 中提取纯文本
 * 简单实现：移除标签，保留文本
 */
function htmlToText(html: string): string {
  // 移除 script 和 style 标签及其内容
  let text = html.replace(/<script[\s\S]*?<\/script>/gi, "");
  text = text.replace(/<style[\s\S]*?<\/style>/gi, "");

  // 移除 HTML 标签
  text = text.replace(/<[^>]+>/g, " ");

  // 解码常见 HTML 实体
  text = text.replace(/&nbsp;/g, " ");
  text = text.replace(/&amp;/g, "&");
  text = text.replace(/&lt;/g, "<");
  text = text.replace(/&gt;/g, ">");
  text = text.replace(/&quot;/g, '"');
  text = text.replace(/&#39;/g, "'");

  // 清理空白
  text = text.replace(/\s+/g, " ");
  text = text.trim();

  return text;
}

/**
 * 创建网页抓取工具
 */
export function createWebFetchTool(): Tool {
  return {
    definition: {
      name: "fetch_webpage",
      description:
        "Fetch a webpage and extract its text content. Useful for reading documentation, articles, or any web page. Returns the main text content with HTML removed.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "The URL of the webpage to fetch",
          },
          max_length: {
            type: "number",
            description: `Maximum characters to return (default ${DEFAULT_MAX_LENGTH})`,
          },
        },
        required: ["url"],
      },
    },
    async execute(args, _ctx) {
      const url = args.url as string;
      if (!url) return "Error: The 'url' parameter is required. Please provide a valid URL, e.g. {\"url\": \"https://example.com\"}.";

      // 验证 URL 格式
      try {
        new URL(url);
      } catch {
        return `Error: Invalid URL format: "${url}"`;
      }

      const maxLength = (args.max_length as number) ?? DEFAULT_MAX_LENGTH;

      try {
        // 发起请求
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);

        let response: Response;
        try {
          response = await fetch(url, {
            signal: controller.signal,
            headers: {
              "User-Agent": "MiniCode/1.0 (AI Coding Assistant)",
              Accept: "text/html, text/plain, */*",
            },
          });
        } finally {
          clearTimeout(timeout);
        }

        // 检查响应状态
        if (!response.ok) {
          return `Error: HTTP ${response.status} ${response.statusText}`;
        }

        // 检查内容类型
        const contentType = response.headers.get("content-type") ?? "";
        if (contentType.includes("application/pdf")) {
          return "Error: PDF files are not supported. Please use a different source.";
        }
        if (contentType.includes("image/")) {
          return "Error: Cannot fetch image URLs. This tool is for text content only.";
        }

        // 获取内容
        const html = await response.text();

        // 提取文本
        const text = htmlToText(html);

        if (!text) {
          return "Error: No text content found on the page.";
        }

        // 截断
        if (text.length <= maxLength) {
          return `Webpage content from ${url}:\n\n${text}`;
        }

        const truncated = text.slice(0, maxLength);
        return `Webpage content from ${url} (truncated to ${maxLength} characters):\n\n${truncated}\n\n[Content truncated...]`;
      } catch (err) {
        if (err instanceof Error) {
          if (err.name === "AbortError") {
            return `Error: Request timed out after ${REQUEST_TIMEOUT / 1000}s`;
          }
          return `Error fetching webpage: ${err.message}`;
        }
        return `Error fetching webpage: ${String(err)}`;
      }
    },
  };
}
