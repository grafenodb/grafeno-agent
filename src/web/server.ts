import { isImage, MAX_ATTACHMENT_BYTES } from "../attachments.js";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { WebApi } from "./api.js";
import type { Device, DeviceStore } from "./devices.js";
import { PAGE_CSS, PAGE_HTML, PAGE_SCRIPT } from "./page.js";

/** The only address the web interface listens on: never another. */
export const WEB_HOST = "127.0.0.1";
export const DEFAULT_WEB_PORT = 7820;
/** What `/api/health` says, so a second start knows its own server from another program. */
export const WEB_AGENT = "grafeno-agent-web";

export class WebStartError extends Error {
  constructor(
    readonly kind: "running" | "taken",
    message: string,
  ) {
    super(message);
  }
}

export interface WebServerOptions {
  readonly port: number;
  readonly devices: DeviceStore;
  readonly version: string;
  /** The API over the agent's services (phase E2); without it, only pairing. */
  readonly api?: WebApi;
  /**
   * The built interface (phase E3): a folder with index.html and assets/.
   * Default: dist/ui beside the agent's code, when it is there; without it,
   * the pairing page of E1.
   */
  readonly ui?: string;
  /** How often an event stream says it is alive. Default: 25 s. */
  readonly keepAliveMs?: number;
}

export interface WebServer {
  /** The address actually bound: always 127.0.0.1. */
  readonly host: string;
  readonly port: number;
  readonly url: string;
  /** A link that pairs the browser opening it (a fresh one-time code). */
  pairingLink(): string;
  close(): Promise<void>;
}

/** The port to use: `--port`, else AGENT_WEB_PORT, else 7820. */
export function webPort(flagValue: string | undefined, env: string | undefined): number {
  const raw = flagValue ?? env;
  if (raw === undefined || raw.trim() === "") return DEFAULT_WEB_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Not a port: ${raw} (a whole number from 1 to 65535)`);
  }
  return port;
}

export const cookieName = (port: number): string => `grafeno_agent_${String(port)}`;

function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** Host names a request may carry: this computer's, with this port (against DNS rebinding). */
export function allowedHost(host: string | undefined, port: number): boolean {
  return host === `${WEB_HOST}:${String(port)}` || host === `localhost:${String(port)}`;
}

/** A request that changes something must come from a page of this server. */
export function sameOrigin(req: IncomingMessage, port: number): boolean {
  const origin = req.headers.origin;
  return (
    origin !== undefined &&
    allowedHost(req.headers.host, port) &&
    origin === `http://${req.headers.host ?? ""}`
  );
}

/** A short name for a browser, from its User-Agent: no more is kept. */
export function browserName(userAgent: string | undefined): string {
  const ua = userAgent ?? "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "A browser";
  const system = /Windows/.test(ua)
    ? "Windows"
    : /Mac OS X/.test(ua)
      ? "macOS"
      : /Android/.test(ua)
        ? "Android"
        : /Linux/.test(ua)
          ? "Linux"
          : "";
  return system ? `${browser} on ${system}` : browser;
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function send(
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  type: string,
  extra: Record<string, string | string[]> = {},
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": type,
    "Cache-Control": "no-store",
    ...extra,
  });
  res.end(body);
}

const json = (res: ServerResponse, status: number, value: unknown, extra = {}): void => {
  send(res, status, JSON.stringify(value), "application/json; charset=utf-8", extra);
};

async function readBytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new Error("too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readBody(req: IncomingMessage, limit = 16_384): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new Error("too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Sends the API's events as Server-Sent Events. A browser that reconnects
 * says the last one it got (Last-Event-ID, or ?after=) and gets what it missed.
 */
function stream(req: IncomingMessage, res: ServerResponse, api: WebApi, keepAliveMs: number): void {
  // Each piece of an answer goes out at once, not held to fill a packet.
  req.socket.setNoDelay(true);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
  });
  const last =
    req.headers["last-event-id"] ??
    new URL(req.url ?? "/", `http://${WEB_HOST}`).searchParams.get("after") ??
    undefined;
  const after = last === undefined || last === "" ? undefined : Number(last);
  const stop = api.subscribe(
    (event) => {
      res.write(
        `id: ${String(event.id)}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`,
      );
    },
    after !== undefined && Number.isInteger(after) && after >= 0 ? after : undefined,
  );
  // Said once it listens: a browser may send changes from here on without missing their events.
  res.write(": connected\n\n");
  const alive = setInterval(() => {
    res.write(": alive\n\n");
  }, keepAliveMs);
  res.on("close", () => {
    clearInterval(alive);
    stop();
  });
}

const UI_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

/** The built interface next to the agent's code (dist/ui), when it was built. */
export function defaultUi(): string | undefined {
  const folder = fileURLToPath(new URL("../ui/", import.meta.url));
  return existsSync(join(folder, "index.html")) ? folder : undefined;
}

/**
 * A file of the built interface for a path: only inside its folder, only
 * the kinds it is made of; nothing else is served from the disk.
 */
function uiFile(root: string, path: string): { body: Buffer; type: string } | undefined {
  const relative = path === "/" || path === "/index.html" ? "index.html" : path.slice(1);
  if (relative.includes("\\") || relative.includes("\0")) return undefined;
  const type = UI_TYPES[extname(relative).toLowerCase()];
  if (!type) return undefined;
  const base = resolve(root);
  const file = resolve(base, relative);
  if (!file.startsWith(base + sep)) return undefined;
  try {
    if (!statSync(file).isFile()) return undefined;
    return { body: readFileSync(file), type };
  } catch {
    return undefined;
  }
}

/** Asks whatever answers on the port whether it is this agent's web server. */
async function isOurs(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = httpRequest(
      {
        host: WEB_HOST,
        port,
        path: "/api/health",
        headers: { Host: `${WEB_HOST}:${String(port)}` },
        timeout: 2000,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => {
          try {
            resolve((JSON.parse(body) as { agent?: string }).agent === WEB_AGENT);
          } catch {
            resolve(false);
          }
        });
      },
    );
    req.on("error", () => {
      resolve(false);
    });
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

/**
 * Phase E1: the web interface's server. It listens on 127.0.0.1 only. A
 * browser is paired once, with a one-time code from the link the agent
 * opens, and then carries an HttpOnly, SameSite=Strict cookie. Every request
 * must name this computer and port as its host; one that changes anything
 * must come from this server's own pages; there are no CORS headers.
 */
export async function startWebServer(options: WebServerOptions): Promise<WebServer> {
  const { devices } = options;
  const ui = options.ui ?? defaultUi();
  // The port actually bound (the one asked for, or the system's choice for 0).
  let port = options.port;
  let cookie = cookieName(port);

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!allowedHost(req.headers.host, port)) {
      json(res, 421, { error: "This server answers only for this computer's own address." });
      return;
    }
    const method = req.method ?? "GET";
    const path = new URL(req.url ?? "/", `http://${WEB_HOST}`).pathname;
    const reading = method === "GET" || method === "HEAD";
    if (!reading && !sameOrigin(req, port)) {
      json(res, 403, { error: "Changes are taken only from this server's own pages." });
      return;
    }
    if (reading && ui && !path.startsWith("/api/")) {
      const file = uiFile(ui, path);
      if (file) {
        // Hashed names never change: the browser may keep them; the page itself, never.
        const keep = path.startsWith("/assets/")
          ? { "Cache-Control": "public, max-age=31536000, immutable" }
          : {};
        send(res, 200, file.body, file.type, keep);
        return;
      }
    }
    if (reading && (path === "/" || path === "/index.html")) {
      send(res, 200, PAGE_HTML, "text/html; charset=utf-8");
      return;
    }
    if (reading && path === "/app.js") {
      send(res, 200, PAGE_SCRIPT, "text/javascript; charset=utf-8");
      return;
    }
    if (reading && path === "/app.css") {
      send(res, 200, PAGE_CSS, "text/css; charset=utf-8");
      return;
    }
    if (reading && path === "/api/health") {
      json(res, 200, { agent: WEB_AGENT, version: options.version });
      return;
    }
    if (method === "POST" && path === "/api/pair") {
      let code: string;
      try {
        const sent = (JSON.parse(await readBody(req)) as { code?: unknown }).code;
        code = typeof sent === "string" ? sent : "";
      } catch {
        json(res, 400, { error: 'Send the pairing code as JSON: {"code": "…"}.' });
        return;
      }
      const paired = devices.pair(code, browserName(req.headers["user-agent"]));
      if (!paired) {
        json(res, 403, {
          error:
            "That pairing code is not valid: it was used, it expired, or it is wrong. Run grafeno-agent web for a new link.",
        });
        return;
      }
      json(
        res,
        200,
        { device: paired.device },
        {
          "Set-Cookie": `${cookie}=${paired.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
        },
      );
      return;
    }
    if (path.startsWith("/api/")) {
      const device: Device | undefined = devices.verify(cookieOf(req, cookie));
      if (!device) {
        json(res, 401, {
          error:
            "This browser is not paired. Run grafeno-agent web on this computer and open the link it gives.",
        });
        return;
      }
      if (reading && path === "/api/me") {
        json(res, 200, { device });
        return;
      }
      const api = options.api;
      if (!api) {
        json(res, 404, { error: "Not found" });
        return;
      }
      if (method === "GET" && path === "/api/events") {
        stream(req, res, api, options.keepAliveMs ?? 25_000);
        return;
      }
      // A file attached to the next message: its bytes as they are, its name in the query.
      if (method === "POST" && path === "/api/attachments") {
        if (!sameOrigin(req, port)) {
          json(res, 403, { error: "Only this server's pages may do that." });
          return;
        }
        const name = new URL(req.url ?? "/", `http://${WEB_HOST}`).searchParams.get("name") ?? "";
        let bytes: Buffer;
        try {
          bytes = await readBytes(req, MAX_ATTACHMENT_BYTES);
        } catch {
          json(res, 413, {
            error: `Files up to ${String(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB.`,
          });
          return;
        }
        const answer = await api.attach(name, bytes);
        json(res, answer.status, answer.body);
        return;
      }
      // An attached file, to show it: an image inline, anything else as a download.
      const file = /^\/api\/attachments\/([A-Za-z0-9-]+)\/([^/]+)$/.exec(path);
      if (reading && file) {
        const found = await api.attachment(file[1] ?? "", decodeURIComponent(file[2] ?? ""));
        if (!found) {
          json(res, 404, { error: "No such file." });
          return;
        }
        const image = isImage(found.type);
        send(res, 200, readFileSync(found.path), image ? found.type : "application/octet-stream", {
          "Content-Disposition": `${image ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(found.name)}`,
        });
        return;
      }
      let body: Record<string, unknown>;
      if (reading) {
        body = Object.fromEntries(new URL(req.url ?? "/", `http://${WEB_HOST}`).searchParams);
      } else {
        try {
          const text = await readBody(req, 65_536);
          const parsed: unknown = text.trim() === "" ? {} : JSON.parse(text);
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            throw new Error("not an object");
          }
          body = parsed as Record<string, unknown>;
        } catch {
          json(res, 400, { error: "Send a JSON object." });
          return;
        }
      }
      const answer = await api.route(method === "HEAD" ? "GET" : method, path, body);
      json(res, answer.status, answer.body);
      return;
    }
    json(res, 404, { error: "Not found" });
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) json(res, 500, { error: "The request failed." });
      else res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EADDRINUSE") {
        reject(error);
        return;
      }
      void isOurs(port).then((ours) => {
        reject(
          ours
            ? new WebStartError(
                "running",
                `Grafeno Agent's web interface is already running on port ${String(port)}.`,
              )
            : new WebStartError(
                "taken",
                `Port ${String(port)} is taken by another program. Choose another with --port or AGENT_WEB_PORT; the agent does not take another port by itself, so an installed app keeps its address.`,
              ),
        );
      });
    });
    server.listen(port, WEB_HOST, () => {
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  port = address.port;
  cookie = cookieName(port);
  const url = `http://${WEB_HOST}:${String(port)}/`;
  return {
    host: address.address,
    port,
    url,
    pairingLink: () => `${url}#pair=${devices.newCode()}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** A pairing link for a server already running: the code goes into the shared file. */
export function pairingLinkFor(port: number, devices: DeviceStore): string {
  return `http://${WEB_HOST}:${String(port)}/#pair=${devices.newCode()}`;
}
