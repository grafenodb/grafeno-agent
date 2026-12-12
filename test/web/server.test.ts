import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { webCommand } from "../../src/app/web-command.js";
import { DeviceStore, PAIRING_MAX_FAILURES } from "../../src/web/devices.js";
import {
  browserName,
  cookieName,
  DEFAULT_WEB_PORT,
  startWebServer,
  webPort,
  WebStartError,
  type WebServer,
} from "../../src/web/server.js";

interface Answer {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

/** A request with exactly the headers given (fetch does not let Host be set). */
function call(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: { Host: `127.0.0.1:${String(port)}`, ...options.headers },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

const dirs: string[] = [];
const servers: WebServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function store(now?: () => number): { devices: DeviceStore; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "grafeno-agent-web-"));
  dirs.push(dir);
  const file = join(dir, "web", "devices.json");
  return { devices: new DeviceStore(file, now), file };
}

async function serve(devices: DeviceStore): Promise<WebServer> {
  const server = await startWebServer({ port: 0, devices, version: "test" });
  servers.push(server);
  return server;
}

const codeOf = (link: string): string => new URL(link).hash.replace("#pair=", "");

async function pair(server: WebServer, code: string): Promise<Answer> {
  const origin = `http://127.0.0.1:${String(server.port)}`;
  return call(server.port, "/api/pair", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
}

const cookieFrom = (answer: Answer): string =>
  ((answer.headers["set-cookie"] as string[] | undefined)?.[0] ?? "").split(";")[0] ?? "";

describe("the web interface's server (E1)", () => {
  it("listens on 127.0.0.1 only, and its link carries a one-time code in the fragment", async () => {
    const { devices } = store();
    const server = await serve(devices);
    expect(server.url).toBe(`http://127.0.0.1:${String(server.port)}/`);
    const link = server.pairingLink();
    expect(link.startsWith(`${server.url}#pair=`)).toBe(true);
    // Only the loopback is bound: nothing answers on the computer's other addresses.
    expect(server.host).toBe("127.0.0.1");
  });

  it("pairs a browser once: an HttpOnly, SameSite=Strict cookie that opens the API", async () => {
    const { devices } = store();
    const server = await serve(devices);
    const code = codeOf(server.pairingLink());
    const paired = await pair(server, code);
    expect(paired.status).toBe(200);
    const header = String((paired.headers["set-cookie"] as string[])[0]);
    expect(header).toContain(`${cookieName(server.port)}=`);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Strict");
    const me = await call(server.port, "/api/me", { headers: { Cookie: cookieFrom(paired) } });
    expect(me.status).toBe(200);
    expect(JSON.parse(me.body)).toMatchObject({ device: { name: "A browser" } });
    // The same code does not pair a second browser.
    expect((await pair(server, code)).status).toBe(403);
  });

  it("refuses the API without the cookie, or with a wrong one", async () => {
    const { devices } = store();
    const server = await serve(devices);
    expect((await call(server.port, "/api/me")).status).toBe(401);
    const paired = await pair(server, codeOf(server.pairingLink()));
    const [name, token] = cookieFrom(paired).split("=") as [string, string];
    const [id] = token.split(".") as [string];
    const forged = await call(server.port, "/api/me", {
      headers: { Cookie: `${name}=${id}.not-the-secret` },
    });
    expect(forged.status).toBe(401);
  });

  it("refuses a foreign Host, even with a good cookie (DNS rebinding)", async () => {
    const { devices } = store();
    const server = await serve(devices);
    const cookie = cookieFrom(await pair(server, codeOf(server.pairingLink())));
    const rebound = await call(server.port, "/api/me", {
      headers: { Host: `evil.example:${String(server.port)}`, Cookie: cookie },
    });
    expect(rebound.status).toBe(421);
    const otherPort = await call(server.port, "/", { headers: { Host: "127.0.0.1:1" } });
    expect(otherPort.status).toBe(421);
    // localhost with this port is this computer too.
    const local = await call(server.port, "/api/me", {
      headers: { Host: `localhost:${String(server.port)}`, Cookie: cookie },
    });
    expect(local.status).toBe(200);
  });

  it("takes changes only from its own pages: a foreign or missing Origin is refused", async () => {
    const { devices } = store();
    const server = await serve(devices);
    const code = codeOf(server.pairingLink());
    const body = JSON.stringify({ code });
    const foreign = await call(server.port, "/api/pair", {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body,
    });
    expect(foreign.status).toBe(403);
    const none = await call(server.port, "/api/pair", { method: "POST", body });
    expect(none.status).toBe(403);
    // The code was not spent by the refused requests.
    expect((await pair(server, code)).status).toBe(200);
  });

  it("sends no CORS headers, and the security headers on every answer", async () => {
    const { devices } = store();
    const server = await serve(devices);
    for (const path of ["/", "/app.js", "/api/health", "/api/me"]) {
      const answer = await call(server.port, path, {
        headers: { Origin: "https://evil.example" },
      });
      expect(answer.headers["access-control-allow-origin"]).toBeUndefined();
      expect(answer.headers["content-security-policy"]).toContain("script-src 'self'");
      expect(answer.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
      expect(answer.headers["x-content-type-options"]).toBe("nosniff");
      expect(answer.headers["cache-control"]).toBe("no-store");
    }
    // The page has no inline script for the policy to allow.
    expect((await call(server.port, "/")).body).not.toMatch(/<script>[^<]/);
  });

  it("refuses a wrong code, retires the code after too many, and an expired one", async () => {
    let now = 1_000_000;
    const { devices } = store(() => now);
    const server = await serve(devices);
    expect((await pair(server, "wrong")).status).toBe(403);
    // Too many wrong codes retire the right one too.
    const code = codeOf(server.pairingLink());
    for (let i = 0; i < PAIRING_MAX_FAILURES; i += 1) await pair(server, `wrong-${String(i)}`);
    expect((await pair(server, code)).status).toBe(403);
    // A code expires.
    const late = codeOf(server.pairingLink());
    now += 16 * 60_000;
    expect((await pair(server, late)).status).toBe(403);
    // No code waiting at all.
    expect((await pair(server, "")).status).toBe(403);
  });

  it("keeps only hashes: no secret or code is written", async () => {
    const { devices, file } = store();
    const server = await serve(devices);
    const code = codeOf(server.pairingLink());
    const waiting = readFileSync(file, "utf8");
    expect(waiting).not.toContain(code);
    const paired = await pair(server, code);
    const [, token] = cookieFrom(paired).split("=") as [string, string];
    const [, secret] = token.split(".") as [string, string];
    const written = readFileSync(file, "utf8");
    expect(written).not.toContain(secret);
    expect(written).not.toContain(code);
    expect(written).toMatch(/"hash": "[0-9a-f]{64}"/);
  });

  it("refuses a device once it is unpaired", async () => {
    const { devices } = store();
    const server = await serve(devices);
    const cookie = cookieFrom(await pair(server, codeOf(server.pairingLink())));
    const id = devices.list()[0]?.id ?? "";
    expect(devices.forget(id)).toBe(true);
    expect((await call(server.port, "/api/me", { headers: { Cookie: cookie } })).status).toBe(401);
    expect(devices.forget(id)).toBe(false);
  });

  it("says when its port is taken by another program, and does not take another", async () => {
    const other: Server = createServer((_req, res) => {
      res.end("someone else");
    });
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const port = (other.address() as { port: number }).port;
    try {
      const { devices } = store();
      const error = await startWebServer({ port, devices, version: "test" }).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(WebStartError);
      expect((error as WebStartError).kind).toBe("taken");
      expect((error as Error).message).toContain("--port");
    } finally {
      await new Promise<void>((resolve) =>
        other.close(() => {
          resolve();
        }),
      );
    }
  });

  it("knows its own server on the port: a second start issues a link the first accepts", async () => {
    const { devices, file } = store();
    const server = await serve(devices);
    const error = await startWebServer({ port: server.port, devices, version: "test" }).catch(
      (e: unknown) => e,
    );
    expect((error as WebStartError).kind).toBe("running");
    // A second process (its own store on the same file) writes the code; the first takes it.
    const said: string[] = [];
    const opened: string[] = [];
    const code = await webCommand(["--port", String(server.port)], {
      say: (line) => said.push(line),
      open: (url) => opened.push(url),
      version: "test",
      env: { GRAFENO_AGENT_DATA: join(file, "..", "..") },
    });
    expect(code).toBe(0);
    expect(said[0]).toContain("already running");
    expect((await pair(server, codeOf(opened[0] ?? ""))).status).toBe(200);
  });
});

describe("the web command", () => {
  it("chooses --port, then AGENT_WEB_PORT, then 7820, and refuses what is not a port", () => {
    expect(webPort(undefined, undefined)).toBe(DEFAULT_WEB_PORT);
    expect(webPort(undefined, "7900")).toBe(7900);
    expect(webPort("8000", "7900")).toBe(8000);
    expect(() => webPort("70000", undefined)).toThrow(/Not a port/);
    expect(() => webPort("abc", undefined)).toThrow(/Not a port/);
    // Not 0 either: an installed app needs the same address each time.
    expect(() => webPort("0", undefined)).toThrow(/Not a port/);
  });

  it("starts, opens the pairing link, stops, and lists and unpairs devices", async () => {
    const dir = mkdtempSync(join(tmpdir(), "grafeno-agent-web-"));
    dirs.push(dir);
    const env = { GRAFENO_AGENT_DATA: dir };
    const said: string[] = [];
    const opened: string[] = [];
    let pairedId = "";
    const free = createServer();
    await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
    const port = (free.address() as { port: number }).port;
    await new Promise<void>((resolve) =>
      free.close(() => {
        resolve();
      }),
    );
    const code = await webCommand(["--port", String(port)], {
      say: (line) => said.push(line),
      open: (url) => opened.push(url),
      version: "test",
      env,
      until: async (server) => {
        const answer = await pair(server, codeOf(opened[0] ?? ""));
        pairedId = (JSON.parse(answer.body) as { device: { id: string } }).device.id;
      },
    });
    expect(code).toBe(0);
    expect(said.join("\n")).toContain("this computer only");
    expect(said.at(-1)).toBe("The web interface stopped.");

    const listed: string[] = [];
    await webCommand(["devices"], { say: (l) => listed.push(l), version: "test", env });
    expect(listed[0]).toContain(pairedId);
    const forgot: string[] = [];
    expect(
      await webCommand(["devices", "--forget", pairedId], {
        say: (l) => forgot.push(l),
        version: "test",
        env,
      }),
    ).toBe(0);
    const after: string[] = [];
    await webCommand(["devices"], { say: (l) => after.push(l), version: "test", env });
    expect(after).toEqual(["No browser is paired."]);
  });

  it("names a browser by its kind and system only", () => {
    expect(
      browserName(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0 Safari/537.36 Edg/150.0",
      ),
    ).toBe("Edge on Windows");
    expect(browserName(undefined)).toBe("A browser");
  });
});
