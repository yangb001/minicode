import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import type { Session } from "../core/session.js";
import type { AgentEvent } from "../core/events.js";

export interface ServerConfig {
  port: number;
  host: string;
  staticDir?: string;
}

/**
 * Web UI HTTP Server
 */
export class WebServer {
  private server: ReturnType<typeof createServer>;
  private session: Session;
  private config: ServerConfig;

  constructor(session: Session, config: ServerConfig) {
    this.session = session;
    this.config = config;

    this.server = createServer((req, res) => {
      this.handleRequest(req, res).catch((err) => {
        console.error("Request error:", err);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end("Internal Server Error");
        }
      });
    });
  }

  /**
   * Start the server
   */
  async start(): Promise<void> {
    return new Promise((resolve) => {
      this.server.listen(this.config.port, this.config.host, () => {
        console.log(`MiniCode Web UI running at http://${this.config.host}:${this.config.port}`);
        resolve();
      });
    });
  }

  /**
   * Stop the server
   */
  async stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  /**
   * Route incoming requests
   */
  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

    // API routes
    if (url.pathname.startsWith("/api/")) {
      await this.handleApiRequest(url, req, res);
      return;
    }

    // Static files
    await this.handleStaticFile(url.pathname, res);
  }

  /**
   * Handle API requests
   */
  private async handleApiRequest(url: URL, req: IncomingMessage, res: ServerResponse): Promise<void> {
    // SSE endpoint - streaming chat
    if (url.pathname === "/api/chat/stream" && req.method === "POST") {
      await this.handleChatStream(req, res);
      return;
    }

    // REST endpoint - send message
    if (url.pathname === "/api/chat/send" && req.method === "POST") {
      await this.handleChatSend(req, res);
      return;
    }

    // Get history
    if (url.pathname === "/api/history" && req.method === "GET") {
      this.sendJson(res, this.session.getHistory());
      return;
    }

    // Get stats
    if (url.pathname === "/api/stats" && req.method === "GET") {
      this.sendJson(res, this.session.getStats());
      return;
    }

    // Clear history
    if (url.pathname === "/api/history" && req.method === "DELETE") {
      this.session.clearHistory();
      this.sendJson(res, { success: true });
      return;
    }

    res.statusCode = 404;
    res.end("Not Found");
  }

  /**
   * Handle SSE streaming chat
   */
  private async handleChatStream(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Set SSE headers
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no", // Nginx proxy compatibility
    });

    // Read request body
    const body = await this.readBody(req);
    let message: string;
    try {
      ({ message } = JSON.parse(body));
    } catch {
      res.write(`data: ${JSON.stringify({ type: "error", message: "Invalid JSON" })}\n\n`);
      res.end();
      return;
    }

    if (!message) {
      res.write(`data: ${JSON.stringify({ type: "error", message: "No message provided" })}\n\n`);
      res.end();
      return;
    }

    // Subscribe to events
    const emitter = this.session.getEventEmitter();
    const unsubscribe = emitter.on((event: AgentEvent) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });

    // Handle client disconnect
    let closed = false;
    req.on("close", () => {
      closed = true;
      unsubscribe();
    });

    try {
      await this.session.send(message);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      if (!closed) {
        res.write(`data: ${JSON.stringify({ type: "error", message: errorMessage })}\n\n`);
      }
    }

    unsubscribe();
    if (!closed) {
      res.end();
    }
  }

  /**
   * Handle REST message send
   */
  private async handleChatSend(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await this.readBody(req);
    let message: string;
    try {
      ({ message } = JSON.parse(body));
    } catch {
      res.statusCode = 400;
      this.sendJson(res, { error: "Invalid JSON" });
      return;
    }

    if (!message) {
      res.statusCode = 400;
      this.sendJson(res, { error: "No message provided" });
      return;
    }

    try {
      const response = await this.session.send(message);
      this.sendJson(res, { response });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      res.statusCode = 500;
      this.sendJson(res, { error: errorMessage });
    }
  }

  /**
   * Serve static files
   */
  private async handleStaticFile(pathname: string, res: ServerResponse): Promise<void> {
    const staticDir = this.config.staticDir ?? resolve(__dirname, "../public");

    // Default to index.html
    if (pathname === "/") {
      pathname = "/index.html";
    }

    const filePath = resolve(staticDir, pathname.slice(1));

    // Security: prevent directory traversal
    if (!filePath.startsWith(staticDir)) {
      res.statusCode = 403;
      res.end("Forbidden");
      return;
    }

    if (!existsSync(filePath)) {
      res.statusCode = 404;
      res.end("Not Found");
      return;
    }

    // MIME type mapping
    const mimeTypes: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".svg": "image/svg+xml",
      ".ico": "image/x-icon",
    };

    const lastDot = filePath.lastIndexOf(".");
    const ext = lastDot >= 0 ? filePath.slice(lastDot) : "";
    const contentType = mimeTypes[ext] ?? "application/octet-stream";

    try {
      const content = await readFile(filePath);
      res.writeHead(200, { "Content-Type": contentType });
      res.end(content);
    } catch {
      res.statusCode = 500;
      res.end("Internal Server Error");
    }
  }

  /**
   * Read request body as string
   */
  private readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on("end", () => resolve(body));
      req.on("error", reject);
    });
  }

  /**
   * Send JSON response
   */
  private sendJson(res: ServerResponse, data: unknown): void {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
  }
}
