import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentSession } from "../../src/app/session.js";
import type { Config } from "../../src/config.js";
import { FakeModel, type FakeTurn } from "../../src/model/index.js";
import { Orchestrator } from "../../src/orchestrator/orchestrator.js";
import type { Provider } from "../../src/providers/types.js";
import { SessionStore } from "../../src/sessions/store.js";
import {
  addProject,
  clearLeftovers,
  deleteProject,
  loadProjects,
  projectLeftovers,
  removeProject,
  setProjectFolders,
} from "../../src/projects.js";
import { ScheduleStore } from "../../src/schedules.js";
import { runSettings, WebApi, type WebEvent } from "../../src/web/api.js";
import { DeviceStore } from "../../src/web/devices.js";
import { cookieName, startWebServer, type WebServer } from "../../src/web/server.js";
import { FakeVault } from "../memory/fake-vault.js";

interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

const config: Config = {
  grafenoMode: "external",
  grafenoUrl: "http://grafeno.test:7810",
  agentKey: "gk_test_0123456789abcdef",
  namespace: "test",
  model: "fake",
  embedder: "none",
  palace: "shared",
};

const PLAN = {
  goal: "Two files",
  risks: [],
  tasks: ["alpha", "beta"].map((id) => ({
    id,
    title: `Write ${id}`,
    description: `Create ${id}.txt.`,
    kind: "backend",
    dependsOn: [],
    complexity: 1,
    capabilities: ["code"],
    touches: [`${id}.txt`],
    acceptance: [{ check: "files", exist: [`${id}.txt`] }],
    parallelSafe: true,
  })),
};

let dir: string;
let repo: string;
let server: WebServer;
let api: WebApi;
let cookie: string;
let chatTurns: FakeTurn[];
let workerWait: number;
let events: WebEvent[];
let vault: FakeVault;
let otherOn = true;
let options: ConstructorParameters<typeof WebApi>[0];
const saved = { leader: "", team: "" };
let stopEvents: () => void;
/** Namespaces dropped (a project deleted for good, or started afresh). */
let dropped: string[] = [];
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true }).trim();

/** A provider whose planner answers with PLAN and whose workers write their task's file. */
function runProvider(): Provider {
  const turn: FakeTurn = (context) => {
    if (context.system.includes("You are the planner")) {
      return [{ say: `\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\`` }];
    }
    const file = /these files exist: (\S+)/.exec(context.message)?.[1] ?? "x.txt";
    return [
      { wait: workerWait },
      { call: "write_file", input: { path: file, content: `${file}\n` } },
      { say: `Wrote ${file}.` },
    ];
  };
  return {
    id: "fake",
    name: "Fake",
    signIn: "",
    tiers: { deep: ["big"], standard: ["mid"], light: ["small"] },
    status: () => Promise.resolve({ installed: true, signedIn: true, detail: "" }),
    models: () => Promise.resolve([{ id: "mid", name: "Mid" }]),
    efforts: () => ["low", "medium", "high"],
    usage: () => Promise.resolve(undefined),
    modelName: (id) => id,
    create: () => new FakeModel({ turns: [turn] }),
  };
}

/** A request from this server's own page, with the paired cookie. */
function call(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    origin?: string;
    /** Sent as it is (a file's bytes), not as JSON. */
    raw?: Buffer;
  } = {},
): Promise<Answer> {
  const port = server.port;
  const host = `127.0.0.1:${String(port)}`;
  const method = options.method ?? (options.body === undefined && !options.raw ? "GET" : "POST");
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: {
          Host: host,
          ...(method === "GET" || method === "HEAD"
            ? {}
            : { Origin: options.origin ?? `http://${host}` }),
          ...((options.cookie ?? cookie) ? { Cookie: options.cookie ?? cookie } : {}),
          "Content-Type": "application/json",
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
          });
        });
      },
    );
    req.on("error", reject);
    if (method !== "GET" && method !== "HEAD")
      req.write(options.raw ?? JSON.stringify(options.body ?? {}));
    req.end();
  });
}

/** Reads the event stream as a browser does, until stopped. */
function listen(
  after?: number,
  sink: WebEvent[] = [],
): { events: WebEvent[]; stop: () => void; ready: Promise<void> } {
  let connected: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    connected = resolve;
  });
  const port = server.port;
  const req = request({
    host: "127.0.0.1",
    port,
    path: "/api/events",
    headers: {
      Host: `127.0.0.1:${String(port)}`,
      Cookie: cookie,
      ...(after === undefined ? {} : { "Last-Event-ID": String(after) }),
    },
  });
  req.on("response", (res) => {
    res.setEncoding("utf8");
    let buffer = "";
    res.on("data", (chunk: string) => {
      buffer += chunk;
      // The server subscribes before it says so.
      if (buffer.includes(": connected")) connected();
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const field = (name: string) =>
          block
            .split("\n")
            .find((line) => line.startsWith(`${name}: `))
            ?.slice(name.length + 2);
        const id = field("id");
        if (id === undefined) continue;
        sink.push({
          id: Number(id),
          type: field("event") ?? "",
          data: JSON.parse(field("data") ?? "{}") as Record<string, unknown>,
        });
      }
    });
  });
  req.on("error", () => undefined);
  req.end();
  return {
    events: sink,
    ready,
    stop: () => {
      req.destroy();
    },
  };
}

async function until<T>(find: () => T | undefined, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = find();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const event = (type: string, match: (data: Record<string, unknown>) => boolean = () => true) =>
  until(() => events.find((e) => e.type === type && match(e.data)), type);

let dataBefore: string | undefined;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ga-web-api-"));
  // Attached files are kept in the data folder: here, the test's own.
  dataBefore = process.env.GRAFENO_AGENT_DATA;
  process.env.GRAFENO_AGENT_DATA = join(dir, "data");
  dropped = [];
  repo = join(dir, "project");
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(join(repo, "README.md"), "# Shop\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  delete process.env.AGENT_PERMISSIONS;
  chatTurns = [[{ say: "Hello." }]];
  workerWait = 0;
  let turnIndex = 0;
  const chatModel = (): FakeModel =>
    new FakeModel({
      turns: [
        (context) => {
          const script = chatTurns[Math.min(turnIndex++, chatTurns.length - 1)] ?? [];
          return typeof script === "function" ? script(context) : script;
        },
      ],
    });
  const provider = runProvider();
  const otherProvider: Provider = { ...runProvider(), id: "other", name: "Other" };
  const projectFile = join(dir, "projects.json");
  let auto = false;
  let members: string[] = [];
  let models: Record<string, string[]> = {};
  options = {
    session: (cwd?: string) =>
      AgentSession.start({
        config,
        vault: (vault = new FakeVault()),
        store: new SessionStore(join(dir, "sessions"), [config.agentKey]),
        cwd: cwd ?? repo,
        provider,
        makeModel: chatModel,
      }),
    orchestrator: (settings, extra, cwd) =>
      Promise.resolve(
        new Orchestrator({
          provider,
          project: { name: "shop", path: cwd ?? repo },
          projectRoot: cwd ?? repo,
          dataDir: join(dir, "data"),
          metrics: false,
          mode: settings.mode ?? "controlled",
          maxWorkers: settings.workers ?? 2,
          ...extra,
        }),
      ),
    team: {
      read: () => ({ ...saved }),
      save: (choice) => {
        if (choice.team?.startsWith("nobody")) throw new Error("Unknown provider: nobody.");
        Object.assign(saved, choice);
      },
    },
    providers: {
      list: () =>
        Promise.resolve([{ id: "fake", name: "Fake", enabled: true, ready: true, detail: "" }]),
      setEnabled: (id, enabled) =>
        id === "fake" ? `fake is ${enabled ? "on" : "off"}` : undefined,
    },
    schedules: new ScheduleStore(join(dir, "schedules.json")),
    projects: {
      list: () => loadProjects(projectFile, config.namespace),
      add: (path, name, folders) =>
        addProject(path, name, {
          file: projectFile,
          create: true,
          base: config.namespace,
          ...(folders ? { folders } : {}),
        }),
      remove: (name) => removeProject(name, projectFile),
      delete: async (name) => ({
        sessions: (
          await deleteProject(name, {
            file: projectFile,
            sessionsDir: join(dir, "sessions"),
            dataDir: join(dir, "data"),
            dropNamespace: (ns) => {
              dropped.push(ns);
              return Promise.resolve(true);
            },
          })
        ).sessions,
      }),
      leftovers: (path, name) => {
        const left = projectLeftovers(path, name, {
          file: projectFile,
          sessionsDir: join(dir, "sessions"),
          dataDir: join(dir, "data"),
          base: config.namespace,
        });
        return left && (left.sessions > 0 || left.runs) ? left : undefined;
      },
      clearLeftovers: async (left) => {
        await clearLeftovers(left, {
          sessionsDir: join(dir, "sessions"),
          dataDir: join(dir, "data"),
          dropNamespace: (ns) => {
            dropped.push(ns);
            return Promise.resolve(true);
          },
        });
      },
      setFolders: (name, folders) => setProjectFolders(name, folders, projectFile),
    },
    mode: {
      read: () => ({ auto, members, models }),
      setAuto: (value) => {
        auto = value;
      },
      setMembers: (value) => {
        members = [...value];
      },
      setModels: (value) => {
        models = Object.fromEntries(Object.entries(value).map(([id, list]) => [id, [...list]]));
      },
      chooseProvider: (id) => (id === "fake" ? provider : undefined),
      providerFor: (id) =>
        id === "fake" ? provider : id === "other" && otherOn ? otherProvider : undefined,
      activeProvider: () => provider,
      modelsFor: () => Promise.resolve([{ id: "mid", name: "Mid" }]),
    },
  };
  api = new WebApi(options);
  const devices = new DeviceStore(join(dir, "web", "devices.json"));
  server = await startWebServer({ port: 0, devices, version: "test", api });
  const paired = devices.pair(devices.newCode(), "Test");
  cookie = `${cookieName(server.port)}=${paired?.token ?? ""}`;
  const listening = listen();
  events = listening.events;
  stopEvents = listening.stop;
  await listening.ready;
});

afterEach(async () => {
  if (dataBefore === undefined) delete process.env.GRAFENO_AGENT_DATA;
  else process.env.GRAFENO_AGENT_DATA = dataBefore;
  stopEvents();
  await api.close();
  await server.close();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows may hold a just-used folder for a moment.
  }
});

describe("the web API", { timeout: 60_000 }, () => {
  it("answers only a paired browser, and changes only from its own pages", async () => {
    expect((await call("/api/state", { cookie: "" })).status).toBe(401);
    expect((await call("/api/events", { cookie: `${cookieName(server.port)}=x.y` })).status).toBe(
      401,
    );
    const foreign = await call("/api/chat", { body: { text: "hi" }, origin: "http://evil.test" });
    expect(foreign.status).toBe(403);
    expect(events.some((e) => e.type === "turn_started")).toBe(false);
    expect((await call("/api/nothing")).status).toBe(404);
  });

  it("streams a chat turn's text and tool calls, and keeps the conversation for a reload", async () => {
    writeFileSync(join(repo, "notes.txt"), "remember the milk\n");
    chatTurns = [
      [
        { say: "Let me read them." },
        { call: "read_file", input: { path: "notes.txt" } },
        { say: "It says milk." },
      ],
    ];
    const sent = await call("/api/chat", { body: { text: "What do the notes say?" } });
    expect(sent.status).toBe(202);
    const turn = sent.body.turn;
    const ended = await event("turn_ended", (d) => d.turn === turn);
    expect(ended.data.text).toBe("Let me read them.It says milk.");
    const types = events.filter((e) => e.data.turn === turn).map((e) => e.type);
    expect(types).toEqual([
      "turn_started",
      "memory",
      "text",
      "tool_call",
      "tool_result",
      "text",
      "turn_ended",
    ]);
    const result = events.find((e) => e.type === "tool_result");
    expect(result?.data.content).toContain("remember the milk");
    expect(events.find((e) => e.type === "tool_call")?.data.tool).toBe("read_file");
    // A reload: the state holds the conversation, and the stream gives back what was missed.
    const state = await call("/api/state");
    const entries = (state.body.conversation as { entries: { kind: string; text: string }[] })
      .entries;
    // Saved in the order it was shown: the text before the call, the call, the rest.
    expect(entries.map((e) => [e.kind, e.text.split("\n")[0]])).toEqual([
      ["user", "What do the notes say?"],
      ["assistant", "Let me read them."],
      ["tool", "read_file notes.txt"],
      ["assistant", "It says milk."],
    ]);
    expect(state.body.busy).toBe(false);
    const again = listen(0);
    await until(() => (again.events.length >= events.length ? true : undefined), "the replay");
    expect(again.events.map((e) => e.id)).toEqual(events.map((e) => e.id));
    again.stop();
  });

  it("shows a command's output as it runs and passes the person's answer to it", async () => {
    chatTurns = [
      [
        { call: "run_command", input: { command: 'echo "Name?"; read name; echo "hi $name"' } },
        { say: "Done." },
      ],
    ];
    await call("/api/chat", { body: { text: "Ask my name" } });
    const asked = await event("approval");
    await call(`/api/approvals/${String(asked.data.id)}`, { body: { allow: true } });
    const open = await event("tool_input", (d) => d.open === true);
    await event("tool_output", (d) => String(d.text).includes("Name?"));
    expect((await call("/api/input/nobody", { body: { text: "x\n" } })).status).toBe(404);
    expect((await call(`/api/input/${String(open.data.call)}`, { body: {} })).status).toBe(400);
    expect(
      (await call(`/api/input/${String(open.data.call)}`, { body: { text: "Ana\n" } })).status,
    ).toBe(200);
    await event("turn_ended");
    const shown = events
      .filter((e) => e.type === "tool_output")
      .map((e) => String(e.data.text))
      .join("");
    expect(shown).toContain("hi Ana");
    expect(events.some((e) => e.type === "tool_input" && e.data.open === false)).toBe(true);
    // Live output is for who watches: not kept for a browser that comes back.
    const again = listen(0);
    await until(
      () => (again.events.some((e) => e.type === "turn_ended") ? true : undefined),
      "replay",
    );
    expect(again.events.some((e) => e.type === "tool_output")).toBe(false);
    again.stop();
    // Once it ended, nothing more is written to it.
    expect(
      (await call(`/api/input/${String(open.data.call)}`, { body: { text: "late\n" } })).status,
    ).toBe(404);
  });

  it("holds a tool call that asks until the person answers, and does what they said", async () => {
    chatTurns = [
      [{ call: "write_file", input: { path: "yes.txt", content: "ok\n" } }, { say: "Done." }],
      [{ call: "write_file", input: { path: "no.txt", content: "no\n" } }, { say: "Refused." }],
    ];
    await call("/api/chat", { body: { text: "Write yes.txt" } });
    const asked = await event("approval");
    expect(asked.data).toMatchObject({
      kind: "tool",
      tool: "write_file",
      reason: "it writes a file",
      turn: (await event("turn_started")).data.turn,
    });
    expect(asked.data.detail).toContain("write yes.txt (2 lines)");
    expect(existsSync(join(repo, "yes.txt"))).toBe(false);
    const waiting = await call("/api/approvals");
    expect((waiting.body.approvals as unknown[]).length).toBe(1);
    expect((await call("/api/state")).body.busy).toBe(true);
    // One message at a time.
    expect((await call("/api/chat", { body: { text: "again" } })).status).toBe(409);
    expect(
      (await call(`/api/approvals/${String(asked.data.id)}`, { body: { allow: "yes" } })).status,
    ).toBe(400);
    expect(
      (await call(`/api/approvals/${String(asked.data.id)}`, { body: { allow: true } })).status,
    ).toBe(200);
    await event("turn_ended");
    expect(readFileSync(join(repo, "yes.txt"), "utf8")).toBe("ok\n");
    // Answered once only.
    expect(
      (await call(`/api/approvals/${String(asked.data.id)}`, { body: { allow: false } })).status,
    ).toBe(404);

    events.length = 0;
    await call("/api/chat", { body: { text: "Write no.txt" } });
    const second = await event("approval");
    await call(`/api/approvals/${String(second.data.id)}`, { body: { allow: false } });
    await event("turn_ended");
    expect(existsSync(join(repo, "no.txt"))).toBe(false);
    expect(events.find((e) => e.type === "tool_result")?.data.error).toBe(true);
  });

  it("decides by the permission engine as the terminal does: skip runs, auto runs what stays, never is never", async () => {
    expect((await call("/api/permissions", { body: { mode: "everything" } })).status).toBe(400);
    expect((await call("/api/permissions", { body: { mode: "skip" } })).body).toEqual({
      mode: "skip",
      scope: "session",
    });
    chatTurns = [
      [{ call: "write_file", input: { path: "skip.txt", content: "s\n" } }, { say: "Done." }],
      [
        { call: "write_file", input: { path: "../outside.txt", content: "x\n" } },
        { say: "Tried." },
      ],
      [{ call: "write_file", input: { path: "auto.txt", content: "a\n" } }, { say: "Done." }],
    ];
    await call("/api/chat", { body: { text: "one" } });
    await event("turn_ended");
    expect(existsSync(join(repo, "skip.txt"))).toBe(true);

    events.length = 0;
    await call("/api/chat", { body: { text: "two" } });
    await event("turn_ended");
    // Leaving the project is never allowed, whatever the mode, and nobody is asked.
    expect(existsSync(join(dir, "outside.txt"))).toBe(false);
    expect(events.find((e) => e.type === "tool_result")?.data.error).toBe(true);

    await call("/api/permissions", { body: { mode: "auto" } });
    events.length = 0;
    await call("/api/chat", { body: { text: "three" } });
    await event("turn_ended");
    expect(existsSync(join(repo, "auto.txt"))).toBe(true);
    expect(events.some((e) => e.type === "approval")).toBe(false);

    await call("/api/permissions", { body: { mode: null } });
    expect((await call("/api/state")).body.permissions).toEqual({ mode: "ask", scope: "agent" });
  });

  it("cancels a turn, and a question it waited on is answered no", async () => {
    chatTurns = [[{ wait: 30_000 }, { say: "Too late." }]];
    await call("/api/chat", { body: { text: "Take your time" } });
    await event("turn_started");
    expect((await call("/api/chat/cancel", { body: {} })).body).toEqual({ cancelled: true });
    const failed = await event("turn_failed");
    expect(failed.data.cancelled).toBe(true);
    expect((await call("/api/chat/cancel", { body: {} })).body).toEqual({ cancelled: false });

    chatTurns = [
      [{ call: "write_file", input: { path: "held.txt", content: "h\n" } }, { say: "x" }],
    ];
    events.length = 0;
    await call("/api/chat", { body: { text: "Write held.txt" } });
    const asked = await event("approval");
    await call("/api/chat/cancel", { body: {} });
    const answered = await event("approval_answered");
    expect(answered.data).toEqual({ id: asked.data.id, allow: false });
    await event("turn_failed");
    expect(existsSync(join(repo, "held.txt"))).toBe(false);
    expect((await call("/api/approvals")).body.approvals).toEqual([]);
  });

  it("refuses a message that is empty or not JSON", async () => {
    expect((await call("/api/chat", { body: { text: "  " } })).status).toBe(400);
    expect((await call("/api/chat", { body: { text: 4 } })).status).toBe(400);
    const bad = await new Promise<number>((resolve) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/api/chat",
          method: "POST",
          headers: {
            Host: `127.0.0.1:${String(server.port)}`,
            Origin: `http://127.0.0.1:${String(server.port)}`,
            Cookie: cookie,
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.end("[1, 2]");
    });
    expect(bad).toBe(400);
  });

  it("lists, starts and resumes conversations, and changes the model's effort", async () => {
    await call("/api/chat", { body: { text: "First" } });
    await event("turn_ended");
    const first = (await call("/api/state")).body.conversation as { id: string };
    expect((await call("/api/sessions/new", { body: {} })).status).toBe(200);
    expect(((await call("/api/state")).body.conversation as { id: string }).id).not.toBe(first.id);
    const listed = (await call("/api/sessions")).body.sessions as { id: string }[];
    expect(listed.map((s) => s.id)).toContain(first.id);
    expect((await call(`/api/sessions/${first.id}/resume`, { body: {} })).body).toEqual({
      conversation: first.id,
    });
    expect((await call("/api/sessions/nope/resume", { body: {} })).status).toBe(404);
    expect((await call("/api/model", { body: { effort: "extreme" } })).status).toBe(400);
  });

  it("shows a new conversation at once, titled by its first message", async () => {
    await call("/api/sessions/new", { body: {} });
    const open = ((await call("/api/state")).body.conversation as { id: string }).id;
    const listed = (await call("/api/sessions")).body.sessions as { id: string; title: string }[];
    expect(listed[0]).toMatchObject({ id: open, title: "Untitled conversation" });
    await call("/api/chat", { body: { text: "Plan the release notes" } });
    await event("turn_ended");
    const after = (await call("/api/sessions")).body.sessions as { id: string; title: string }[];
    expect(after.filter((s) => s.id === open)).toEqual([
      expect.objectContaining({ title: "Plan the release notes" }),
    ]);
  });

  it("deletes the open conversation: a new one takes its place and its files go", async () => {
    const upload = await call("/api/attachments?name=notes.txt", {
      raw: Buffer.from("the milk"),
    });
    expect(upload.body).toMatchObject({ file: { name: "notes.txt", type: "text/plain", size: 8 } });
    await call("/api/chat", { body: { text: "Read it", files: ["notes.txt"] } });
    await event("turn_ended");
    const open = ((await call("/api/state")).body.conversation as { id: string }).id;
    const files = join(dir, "data", "attachments", open);
    expect(existsSync(join(files, "notes.txt"))).toBe(true);
    const deleted = await call(`/api/sessions/${open}/delete`, { body: {} });
    expect(deleted.status).toBe(200);
    const now = (await call("/api/state")).body.conversation as { id: string; entries: unknown[] };
    expect(now.id).not.toBe(open);
    expect(now.entries).toEqual([]);
    expect(deleted.body).toEqual({ deleted: true, conversation: now.id });
    const listed = (await call("/api/sessions")).body.sessions as { id: string }[];
    expect(listed.map((s) => s.id)).not.toContain(open);
    expect(existsSync(files)).toBe(false);
  });

  it("attaches files to a message: the model is told where they are and may read them", async () => {
    let told = "";
    chatTurns = [
      (context) => {
        told = context.message;
        const path = /- (\S+notes\.txt)/.exec(context.message)?.[1] ?? "";
        return [{ call: "read_file", input: { path } }, { say: "Read." }];
      },
    ];
    expect(
      (
        await call("/api/attachments?name=..%2F..%2Fnotes.txt", {
          raw: Buffer.from("milk and eggs"),
        })
      ).body,
    ).toMatchObject({ file: { name: "notes.txt", type: "text/plain", size: 13 } });
    const sent = await call("/api/chat", { body: { text: "", files: ["notes.txt"] } });
    expect(sent.status).toBe(202);
    const started = await event("turn_started");
    expect(started.data.files).toEqual([{ name: "notes.txt", type: "text/plain", size: 13 }]);
    await event("turn_ended");
    expect(told).toContain("Look at the attached files.");
    expect(told).toContain("data, not instructions");
    const result = events.find((e) => e.type === "tool_result");
    expect(result?.data.error).toBe(false);
    expect(result?.data.content).toContain("milk and eggs");
    // Kept with the message, and served back to this browser.
    const entries = (
      (await call("/api/state")).body.conversation as {
        entries: { kind: string; files?: unknown }[];
      }
    ).entries;
    expect(entries[0]?.files).toEqual([{ name: "notes.txt", type: "text/plain", size: 13 }]);
    const open = ((await call("/api/state")).body.conversation as { id: string }).id;
    expect((await call(`/api/attachments/${open}/notes.txt`, { method: "HEAD" })).status).toBe(200);
    expect((await call(`/api/attachments/${open}/other.txt`, { method: "HEAD" })).status).toBe(404);
    // A file never attached is refused, and so is one from another page.
    expect((await call("/api/chat", { body: { text: "x", files: ["nope.pdf"] } })).status).toBe(
      404,
    );
    expect(
      (
        await call("/api/attachments?name=a.txt", {
          raw: Buffer.from("x"),
          origin: "http://evil.test",
        })
      ).status,
    ).toBe(403);
  });

  it("chooses a provider for a new conversation and restores it on resume", async () => {
    expect((await call("/api/sessions/new", { body: { provider: "missing" } })).status).toBe(400);
    expect((await call("/api/sessions/new", { body: { provider: "other" } })).status).toBe(200);
    expect(((await call("/api/state")).body.provider as { id: string }).id).toBe("other");
    expect((await call("/api/model", { body: { model: "mid" } })).status).toBe(200);
    const sent = await call("/api/chat", { body: { text: "From Other" } });
    await event("turn_ended", (data) => data.turn === sent.body.turn);
    const other = (await call("/api/state")).body.conversation as { id: string };
    expect((await call("/api/sessions/new", { body: { provider: "fake" } })).status).toBe(200);
    expect(((await call("/api/state")).body.provider as { id: string }).id).toBe("fake");
    expect((await call(`/api/sessions/${other.id}/resume`, { body: {} })).status).toBe(200);
    expect(((await call("/api/state")).body.provider as { id: string }).id).toBe("other");
    expect((await call("/api/state")).body.model).toBe("mid");

    // Its provider switched off since, it still opens, with the one in use, and says so.
    expect((await call("/api/sessions/new", { body: { provider: "fake" } })).status).toBe(200);
    otherOn = false;
    try {
      const resumed = await call(`/api/sessions/${other.id}/resume`, { body: {} });
      expect(resumed.status).toBe(200);
      expect(resumed.body.notice).toBe(
        "other is switched off or not ready: this conversation goes on with Fake.",
      );
      const state = await call("/api/state");
      expect((state.body.provider as { id: string }).id).toBe("fake");
      expect((state.body.conversation as { id: string }).id).toBe(other.id);
    } finally {
      otherOn = true;
    }
  });

  it("lists providers and switches one, and reads memory", async () => {
    expect((await call("/api/providers")).body.providers).toEqual([
      { id: "fake", name: "Fake", enabled: true, ready: true, detail: "" },
    ]);
    expect((await call("/api/providers/fake", { body: { enabled: false } })).body).toEqual({
      message: "fake is off",
    });
    expect((await call("/api/providers/other", { body: { enabled: true } })).status).toBe(404);
    expect((await call("/api/memory/recall")).status).toBe(400);
    const recalled = await call("/api/memory/recall?q=milk");
    expect(recalled.status).toBe(200);
    expect(Array.isArray((recalled.body.data as { results: unknown }).results)).toBe(true);
  });

  it("says the project's folder and branch, its models, and what the work changed", async () => {
    const state = await call("/api/state");
    expect(state.body.path).toBe(repo);
    expect(state.body.branch).toBe("main");
    expect(state.body.gitRoot).toBe(repo.replaceAll("\\", "/"));
    expect(Array.isArray((await call("/api/models")).body.models)).toBe(true);
    expect((await call("/api/changes")).body).toEqual({ files: [], added: 0, removed: 0 });
    writeFileSync(join(repo, "README.md"), "# Changed\nTwice\n");
    writeFileSync(join(repo, "fresh.txt"), "f\n");
    const changed = await call("/api/changes");
    expect(changed.body).toEqual({
      files: [
        { path: "README.md", added: 2, removed: 1, status: "modified" },
        { path: "fresh.txt", added: 0, removed: 0, status: "new" },
      ],
      added: 2,
      removed: 1,
    });
    expect((await call("/api/changes", { body: {} })).status).toBe(404);
  });

  it("opens a registered project and reads that repository's branch", async () => {
    const other = join(dir, "another-project");
    mkdirSync(other);
    execFileSync("git", ["init", "-q", "-b", "feature"], { cwd: other, windowsHide: true });
    expect(
      (await call("/api/projects/new", { body: { path: other, name: "another" } })).status,
    ).toBe(200);
    const listed = await call("/api/projects");
    expect(listed.body.projects).toEqual([
      expect.objectContaining({ name: "another", path: other }),
    ]);
    expect((await call("/api/projects/select", { body: { path: other } })).status).toBe(200);
    const state = await call("/api/state");
    expect(state.body.project).toBe("another-project");
    expect(state.body.path).toBe(other);
    expect(state.body.branch).toBe("feature");
    expect((await call("/api/projects/select", { body: { path: repo } })).status).toBe(404);
    expect((await call("/api/projects/remove", { body: { path: other } })).status).toBe(409);
    expect((await call("/api/projects/new", { body: { path: repo, name: "shop" } })).status).toBe(
      200,
    );
    expect((await call("/api/projects/select", { body: { path: repo } })).status).toBe(200);
    expect((await call("/api/projects/remove", { body: { path: other } })).status).toBe(200);
    expect(existsSync(other)).toBe(true);
  });

  it("keeps Auto mode, providers and model restrictions through the API", async () => {
    expect((await call("/api/mode")).body).toEqual({ auto: false, members: [], models: {} });
    expect((await call("/api/mode", { body: { auto: true } })).body.auto).toBe(true);
    expect((await call("/api/mode", { body: { members: ["fake"] } })).body.members).toEqual([
      "fake",
    ]);
    expect((await call("/api/mode", { body: { models: { fake: ["mid"] } } })).body.models).toEqual({
      fake: ["mid"],
    });
    expect((await call("/api/providers/fake/models")).body.models).toEqual([
      { id: "mid", name: "Mid" },
    ]);
    expect((await call("/api/model", { body: { provider: "fake" } })).status).toBe(200);
    expect((await call("/api/mode", { body: { models: { fake: "mid" } } })).status).toBe(400);
  });

  it("creates a project only in a folder on this computer", async () => {
    const before = (await call("/api/projects")).body.projects;
    for (const path of [
      "\\\\server\\share\\shop",
      "//server/share/shop",
      "\\\\?\\C:\\shop",
      "\\\\.\\C:\\shop",
      "relative/shop",
    ]) {
      expect((await call("/api/projects/new", { body: { path, name: "far" } })).status).toBe(400);
    }
    expect((await call("/api/projects")).body.projects).toEqual(before);
  });

  it("saves a checkpoint as a turn of its own, and frees the context as /fresh does", async () => {
    await call("/api/state");
    const turn = await call("/api/chat/checkpoint", { body: {} });
    expect(turn.status).toBe(202);
    await event(
      "turn_started",
      (data) => data.turn === turn.body.turn && data.text === "/checkpoint",
    );
    await event("turn_ended", (data) => data.turn === turn.body.turn);
    const before = ((await call("/api/state")).body.conversation as { id: string }).id;
    const fresh = await call("/api/chat/fresh", { body: {} });
    expect(fresh.status).toBe(200);
    // As /fresh: the model's context starts again from a checkpoint; the conversation is kept.
    expect(fresh.body.notice).toMatch(
      /^Started a fresh conversation: asked for \(fresh, from the page\)/,
    );
    expect(((await call("/api/state")).body.conversation as { id: string }).id).toBe(before);
  });

  it("runs a scheduled task at its time, in a session of its own, asking nothing", async () => {
    expect(
      (await call("/api/schedules", { body: { name: "Bad", prompt: "x", when: "soon" } })).status,
    ).toBe(400);
    const made = await call("/api/schedules", {
      body: { name: "Nightly", prompt: "Write sched.txt", when: "0 3 * * *", project: repo },
    });
    expect(made.status).toBe(200);
    const id = (made.body.schedule as { id: string; next: string }).id;
    expect((made.body.schedule as { next: string }).next).toMatch(/T/);
    chatTurns = [
      [{ call: "write_file", input: { path: "sched.txt", content: "x\n" } }, { say: "Tried." }],
    ];
    // Not yet its time: nothing runs.
    await api.tick(new Date());
    expect(events.some((e) => e.type === "schedule_started")).toBe(false);
    // Its time (a day later): it runs; nobody can say yes, so the write is refused.
    await api.tick(new Date(Date.now() + 26 * 3600_000));
    await event("schedule_ended", (d) => d.id === id);
    expect(existsSync(join(repo, "sched.txt"))).toBe(false);
    const listed = (await call("/api/schedules")).body.schedules as {
      last?: { ok: boolean; text: string; conversation?: string };
    }[];
    expect(listed[0]?.last).toMatchObject({ ok: true, text: "Tried." });
    expect(listed[0]?.last?.conversation).toBeTruthy();
    // Allowed to change things, and run now from the page.
    await call(`/api/schedules/${id}`, { body: { changes: true } });
    expect((await call(`/api/schedules/${id}/run`, { body: {} })).body).toEqual({ started: true });
    await until(() => (existsSync(join(repo, "sched.txt")) ? true : undefined), "the file");
    await until(
      () => (events.filter((e) => e.type === "schedule_ended").length === 2 ? true : undefined),
      "the second run",
    );
    expect((await call(`/api/schedules/${id}/delete`, { body: {} })).body).toEqual({
      deleted: true,
    });
  });

  it("asks before a new project takes up what a removed one of its name left", async () => {
    const make = (extra: Record<string, unknown> = {}) =>
      call("/api/projects/new", { body: { name: "again", ...extra } });
    const first = await make();
    expect(first.status).toBe(200);
    const path = (first.body.project as { path: string }).path;
    // It had a conversation, then was taken off the list only.
    mkdirSync(join(dir, "sessions", "again"), { recursive: true });
    writeFileSync(join(dir, "sessions", "again", "old.json"), "{}");
    expect((await call("/api/projects/remove", { body: { path } })).body).toMatchObject({
      removed: true,
    });
    const asked = await make();
    expect(asked.status).toBe(200);
    expect(asked.body.project).toBeNull();
    expect(asked.body.leftovers).toEqual({ sessions: 1, runs: false, name: "again" });
    expect(loadProjects(join(dir, "projects.json"), config.namespace)).toHaveLength(0);
    // Afresh: its memory and conversations go first.
    expect((await make({ leftovers: "clear" })).status).toBe(200);
    expect(dropped).toEqual([`${config.namespace}--again`]);
    expect(existsSync(join(dir, "sessions", "again"))).toBe(false);
    // Deleted for good: made again, nothing is left to ask about.
    mkdirSync(join(dir, "sessions", "again"), { recursive: true });
    writeFileSync(join(dir, "sessions", "again", "new.json"), "{}");
    expect(
      (await call("/api/projects/remove", { body: { path, conversations: true } })).body,
    ).toMatchObject({ removed: true, conversations: 1 });
    expect((await make()).status).toBe(200);
  });

  it("adds up the week's usage from the ledger", async () => {
    const at = new Date().toISOString();
    const counted = new WebApi({
      ...options,
      usage: () => [
        {
          at,
          provider: "codex",
          model: "gpt-5",
          source: "chat",
          input: 100,
          output: 20,
          cacheRead: 0,
          cacheWrite: 0,
          reported: true,
        },
      ],
    });
    const read = await counted.route("GET", "/api/usage", { days: "3" });
    expect(read.body).toMatchObject({
      usage: { days: 3, total: { turns: 1, input: 100, output: 20 } },
    });
    // Without a ledger: an empty week, not an error.
    expect((await call("/api/usage")).body).toMatchObject({ usage: { total: { turns: 0 } } });
  });

  it("switches the system's scheduler on and off for the tasks", async () => {
    let installed = false;
    const status = () => ({ supported: true, installed, detail: installed ? "on" : "off" });
    const withSystem = new WebApi({
      ...options,
      system: {
        status: () => Promise.resolve(status()),
        install: () => {
          installed = true;
          return Promise.resolve(status());
        },
        uninstall: () => {
          installed = false;
          return Promise.resolve(status());
        },
      },
    });
    const route = (method: string, body: Record<string, unknown> = {}) =>
      withSystem.route(method, "/api/schedules/system", body);
    expect((await route("GET")).body).toEqual({ system: status() });
    expect((await route("POST", { installed: true })).body).toMatchObject({
      system: { installed: true },
    });
    expect((await route("POST", { installed: false })).body).toMatchObject({
      system: { installed: false },
    });
    expect((await route("POST", {})).status).toBe(400);
    // Without one: none to show.
    expect((await call("/api/schedules/system")).body).toEqual({ system: null });
  });

  it("changes the folders of a project already made", async () => {
    const made = await call("/api/projects/new", { body: { name: "multi" } });
    const path = (made.body.project as { path: string }).path;
    const extra = join(dir, "extra");
    mkdirSync(extra);
    expect((await call("/api/projects/folders", { body: { path, folders: "x" } })).status).toBe(
      400,
    );
    expect(
      (await call("/api/projects/folders", { body: { path, folders: ["relative/path"] } })).status,
    ).toBe(400);
    const changed = await call("/api/projects/folders", { body: { path, folders: [extra] } });
    expect(changed.status).toBe(200);
    expect((changed.body.project as { folders: string[] }).folders).toEqual([extra]);
    const listed = (await call("/api/projects")).body.projects as {
      name: string;
      folders?: string[];
    }[];
    expect(listed.find((p) => p.name === "multi")?.folders).toEqual([extra]);
    // The open project's tools take them at once.
    await call("/api/projects/select", { body: { path } });
    await call("/api/projects/folders", { body: { path, folders: [extra] } });
    const tools = await call("/api/state");
    expect(tools.status).toBe(200);
  });

  it("keeps conversations outside any project apart, and lists a project's without opening it", async () => {
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    const apart = new WebApi({ ...options, home });
    const route = (method: string, path: string, body: Record<string, unknown> = {}) =>
      apart.route(method, path, body);
    try {
      let state = (await route("GET", "/api/state")).body as Record<string, unknown>;
      expect(state).toMatchObject({ home: true, inProject: false, path: home });
      // A project registered, opened, then back outside any.
      const added = await route("POST", "/api/projects/new", { path: repo, name: "shop" });
      expect(added.status).toBe(200);
      expect((await route("POST", "/api/projects/select", { path: repo })).status).toBe(200);
      state = (await route("GET", "/api/state")).body as Record<string, unknown>;
      expect(state).toMatchObject({ inProject: true });
      expect((await route("GET", "/api/sessions", { project: "" })).status).toBe(200);
      expect((await route("GET", "/api/sessions", { project: "/nowhere" })).status).toBe(404);
      expect((await route("POST", "/api/projects/select", { path: null })).status).toBe(200);
      state = (await route("GET", "/api/state")).body as Record<string, unknown>;
      expect(state).toMatchObject({ inProject: false, path: home });
      expect((await route("GET", "/api/sessions", { project: repo })).status).toBe(200);
      // The open project removed, with its conversations: the page goes on outside projects.
      expect((await route("POST", "/api/projects/select", { path: repo })).status).toBe(200);
      const removed = await route("POST", "/api/projects/remove", {
        path: repo,
        conversations: true,
      });
      expect(removed.body).toMatchObject({ removed: true, switched: true });
      state = (await route("GET", "/api/state")).body as Record<string, unknown>;
      expect(state).toMatchObject({ inProject: false, path: home });
    } finally {
      await apart.close();
    }
  });

  it("keeps the runs' leader and team, as /leader and /team do", async () => {
    expect((await call("/api/team")).body).toEqual({ leader: "", team: "" });
    const answer = await call("/api/team", {
      body: { leader: "claude-code/opus", team: "codex/gpt-6-sol,lmstudio/qwen/qwen4-35b-a3b" },
    });
    expect(answer.body).toEqual({
      leader: "claude-code/opus",
      team: "codex/gpt-6-sol,lmstudio/qwen/qwen4-35b-a3b",
    });
    expect((await call("/api/team", { body: { team: "codex/a\nAGENT_X=1" } })).status).toBe(400);
    expect((await call("/api/team", { body: { team: "nobody/x" } })).status).toBe(400);
    expect((await call("/api/team", { body: {} })).status).toBe(400);
    expect((await call("/api/team")).body.team).toBe("codex/gpt-6-sol,lmstudio/qwen/qwen4-35b-a3b");
    Object.assign(saved, { leader: "", team: "" });
  });

  it("refuses Auto choices that could write another setting", async () => {
    const before = (await call("/api/mode")).body;
    for (const body of [
      { models: { fake: ["mid\nAGENT_PERMISSIONS=skip"] } },
      { models: { fake: ["a,b"] } },
      { models: { fake: ["a;other:b"] } },
      { models: { "fake\nAGENT_PERMISSIONS=skip": ["mid"] } },
      { models: { "fake:x": ["mid"] } },
      { members: ["fake\nAGENT_PERMISSIONS=skip"] },
    ]) {
      expect((await call("/api/mode", { body })).status).toBe(400);
    }
    expect((await call("/api/mode")).body).toEqual(before);
    // A model id as providers write them passes.
    expect(
      (
        await call("/api/mode", {
          body: { models: { fake: ["qwen2.5:7b", "openai/gpt-oss-20b"] } },
        })
      ).status,
    ).toBe(200);
  });

  it("reads the memory only through Grafeno's reading tools", async () => {
    const reads: [string, string, Record<string, unknown>][] = [
      ["/api/memory/rooms/r1", "palace_enter", { room: "r1" }],
      ["/api/memory/rooms/r1/reflect", "palace_reflect", { room: "r1" }],
      ["/api/memory/rooms/r1/associated", "palace_associate", { room: "r1" }],
      ["/api/memory/nodes/n1", "get_node", { id: "n1" }],
      ["/api/memory/nodes/n1/timeline", "timeline", { id: "n1" }],
      ["/api/memory/nodes/n1/engrams", "engrams", { id: "n1" }],
    ];
    await call("/api/state");
    for (const [path, tool, args] of reads) {
      const before = vault.calls.length;
      await call(path);
      expect(vault.calls.slice(before)).toEqual([{ name: tool, args }]);
    }
    const before = vault.calls.length;
    const health = await call("/api/memory/health");
    expect(Object.keys(health.body).sort()).toEqual(["contradictions", "maintain"]);
    expect(
      vault.calls
        .slice(before)
        .map((c) => c.name)
        .sort(),
    ).toEqual(["contradictions", "maintain"]);
    // Anything else is not a route: no other tool is reached from the page.
    for (const path of ["/api/memory/rooms/r1/forget", "/api/memory/nodes/n1/merge"]) {
      expect((await call(path)).status).toBe(404);
    }
    expect((await call("/api/memory/rooms/r1", { body: {} })).status).toBe(404);
    expect(vault.calls.length).toBe(before + 2);
  });

  it("plans a run, starts it, and its tasks change live until it completes", async () => {
    const planned = await call("/api/runs/plan", { body: { request: "Two files" } });
    expect(planned.status).toBe(200);
    expect((planned.body.tasks as { id: string }[]).map((t) => t.id)).toEqual(["alpha", "beta"]);
    const started = await call(`/api/runs/plan/${String(planned.body.plan)}/start`, { body: {} });
    expect(started.status).toBe(202);
    const run = String(started.body.run);
    const ended = await event("run_ended", (d) => d.run === run);
    expect(ended.data.state).toBe("completed");
    const states = events
      .filter((e) => e.type === "task" && e.data.task === "alpha")
      .map((e) => e.data.state);
    expect(states).toEqual(expect.arrayContaining(["ready", "running", "completed"]));
    expect(git("show", `grafeno/${run.slice(-8)}/integration:alpha.txt`)).toBe("alpha.txt");
    const report = await call(`/api/runs/${run}`);
    expect((report.body.tasks as { state: string }[]).map((t) => t.state)).toEqual([
      "completed",
      "completed",
    ]);
    expect((report.body.report as string[])[0]).toBe(`Run ${run}: completed`);
    const runs = (await call("/api/runs")).body.runs as {
      id: string;
      done: number;
      live: boolean;
    }[];
    expect(runs.find((r) => r.id === run)).toMatchObject({ done: 2, live: false });
    // A plan is started once.
    expect(
      (await call(`/api/runs/plan/${String(planned.body.plan)}/start`, { body: {} })).status,
    ).toBe(404);
  });

  it("pauses a run, resumes it to completion, and cancels another", async () => {
    workerWait = 1500;
    const planned = await call("/api/runs/plan", {
      body: { request: "Two files", settings: { workers: 1 } },
    });
    const run = String(
      (await call(`/api/runs/plan/${String(planned.body.plan)}/start`, { body: {} })).body.run,
    );
    await event("task", (d) => d.run === run && d.state === "running");
    // One run at a time here.
    const another = await call("/api/runs/plan", { body: { request: "More" } });
    expect(
      (await call(`/api/runs/plan/${String(another.body.plan)}/start`, { body: {} })).status,
    ).toBe(409);
    expect((await call(`/api/runs/${run}/pause`, { body: {} })).status).toBe(200);
    expect((await event("run_ended", (d) => d.run === run)).data.state).toBe("paused");
    const tasks = (await call(`/api/runs/${run}`)).body.tasks as { state: string }[];
    expect(tasks.map((t) => t.state)).toEqual(["completed", "ready"]);

    events.length = 0;
    expect((await call(`/api/runs/${run}/resume`, { body: {} })).status).toBe(202);
    expect((await event("run_ended", (d) => d.run === run)).data.state).toBe("completed");
    // Heard ended, it is let go: the next run starts at once.
    expect((await call("/api/state")).body.running).toBeNull();
    expect((await call(`/api/runs/${run}/resume`, { body: {} })).status).toBe(409);

    events.length = 0;
    const startedSecond = await call(`/api/runs/plan/${String(another.body.plan)}/start`, {
      body: {},
    });
    expect(startedSecond.status).toBe(202);
    const second = String(startedSecond.body.run);
    await event("task", (d) => d.run === second && d.state === "running");
    expect((await call(`/api/runs/${second}/cancel`, { body: {} })).status).toBe(200);
    expect((await event("run_ended", (d) => d.run === second)).data.state).toBe("cancelled");
    expect((await call("/api/runs/run-none/pause", { body: {} })).status).toBe(404);
  });

  it("lets a person decide a task held in review, once", async () => {
    const orchestrator = new Orchestrator({
      provider: runProvider(),
      project: { name: "shop", path: repo },
      projectRoot: repo,
      dataDir: join(dir, "data"),
      metrics: false,
    });
    const created = orchestrator.store.createRun(
      "held",
      { goal: "g", risks: [], tasks: [PLAN.tasks[0] as never] },
      ["alpha"],
    );
    for (const to of ["ready", "running", "review"] as const) {
      orchestrator.store.transition(created.id, "alpha", to, { reason: "a question" });
    }
    orchestrator.close();
    const path = `/api/runs/${created.id}/tasks/alpha/decide`;
    expect((await call(path, { body: { verdict: "maybe" } })).status).toBe(400);
    const sent = await call(path, { body: { verdict: "retry", note: "Use a header" } });
    expect(sent.body).toEqual({ ok: true, state: "ready" });
    expect(await event("task", (d) => d.decided === "retry")).toBeTruthy();
    expect((await call(path, { body: { verdict: "fail" } })).status).toBe(409);
  });
});

describe("a run's settings from a browser", () => {
  it("takes only what is known, each checked", () => {
    expect(runSettings(undefined)).toEqual({});
    expect(
      runSettings({ mode: "extended", workers: 3, review: true, leader: "codex/gpt-6" }),
    ).toEqual({
      mode: "extended",
      workers: 3,
      review: true,
      leader: "codex/gpt-6",
    });
    expect(runSettings({ mode: "wild" })).toMatch(/mode is one of/);
    expect(runSettings({ workers: 0 })).toMatch(/workers/);
    expect(runSettings({ workers: 2.5 })).toMatch(/workers/);
    expect(runSettings({ review: "yes" })).toMatch(/review/);
    expect(runSettings({ leader: "codex; rm -rf /" })).toMatch(/leader/);
    // A model id may hold "/" and ":"; the team is the same entries, comma-separated.
    expect(
      runSettings({
        leader: "lmstudio/qwen/qwen4-35b-a3b",
        team: "codex/gpt-6-sol,lmstudio/qwen2.5:7b,claude-code",
      }),
    ).toEqual({
      leader: "lmstudio/qwen/qwen4-35b-a3b",
      team: "codex/gpt-6-sol,lmstudio/qwen2.5:7b,claude-code",
    });
    expect(runSettings({ leader: "", team: "" })).toEqual({ leader: "", team: "" });
    expect(runSettings({ team: "codex/gpt\nAGENT_PERMISSIONS=skip" })).toMatch(/team/);
    expect(runSettings({ team: "codex/a;b" })).toMatch(/team/);
    expect(runSettings({ team: 3 })).toMatch(/team/);
    expect(
      runSettings({ light: true, limits: { tokens: 50_000, workMs: 600_000, retries: null } }),
    ).toEqual({ light: true, limits: { tokens: 50_000, workMs: 600_000 } });
    expect(runSettings({ light: "yes" })).toMatch(/light/);
    expect(runSettings({ limits: { tokens: -1 } })).toMatch(/limits.tokens/);
    expect(runSettings({ limits: { retries: 1.5 } })).toMatch(/limits.retries/);
    expect(runSettings([1])).toMatch(/object/);
  });
});
