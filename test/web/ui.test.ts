import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { build } from "vite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentSession } from "../../src/app/session.js";
import type { Config } from "../../src/config.js";
import type { VaultAnswer } from "../../src/memory/vault.js";
import { FakeModel, type FakeTurn } from "../../src/model/index.js";
import { Orchestrator } from "../../src/orchestrator/orchestrator.js";
import type { Provider } from "../../src/providers/types.js";
import { SessionStore } from "../../src/sessions/store.js";
import { WebApi } from "../../src/web/api.js";
import { DeviceStore } from "../../src/web/devices.js";
import { startWebServer, type WebServer } from "../../src/web/server.js";
import { FakeVault } from "../memory/fake-vault.js";

/**
 * Phase E3: the interface in a real browser, against the fake model. The
 * browser is the one already installed (Edge, else Chrome), or
 * AGENT_TEST_BROWSER; none is downloaded. Without one, these are skipped.
 */
async function launch(): Promise<Browser | undefined> {
  const path = process.env.AGENT_TEST_BROWSER;
  if (path) return chromium.launch({ executablePath: path });
  for (const channel of ["msedge", "chrome"]) {
    try {
      return await chromium.launch({ channel });
    } catch {
      // Not installed: the next one.
    }
  }
  return undefined;
}

const browser = await launch();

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

const data = (value: unknown): VaultAnswer => ({
  text: JSON.stringify(value),
  isError: false,
  data: value,
});

/** Grafeno's palace and two memories, as the real one answers (2026-12-12, 0.10.1). */
const MEMORY = {
  palace_map: () =>
    data({
      palaces: [
        {
          id: "p1",
          name: "shop",
          description: "What Grafeno Agent knows about the project shop.",
          rooms: [{ id: "r1", name: "General", topic: "work on shop", memories: 2 }],
        },
      ],
    }),
  palace_enter: () =>
    data({
      checkpoint: null,
      context: "## Memory\n[1] Prices (Decision)\nPrices are kept in cents.",
    }),
  recall: () =>
    data({
      results: [
        { id: "n1", name: "Prices", labels: ["Decision"], text: "Prices are kept in cents." },
      ],
    }),
  palace_reflect: () =>
    data({
      scope: "the room General",
      known: { memories: 2, facts: 3 },
      totals: { verified: 1, unsupported: 1, uncertain: 0, conflicts: 0, gaps: 1, stale: 0 },
      conflicts: [],
      gaps: [{ id: "n1", text: "Prices: which currency", why: "open question" }],
      stale: [],
      next: [],
    }),
  palace_associate: () => data({ room: "r1", rooms: [{ id: "r2", name: "Checkout" }] }),
  timeline: () =>
    data({
      id: "n1",
      timeline: [{ at: "2026-12-01", kind: "created", text: "Prices was recorded" }],
    }),
  engrams: () => data({ engrams: [{ id: "e1", members: ["n1", "n2"] }] }),
  maintain: () =>
    data({
      health: { nodes: 22, edges: 26, contradictions: 0 },
      duplicates: [{}],
      weak: [],
      superseded: [],
      consolidation: [],
      engrams: { weak: [], stale: [], overlapping: [] },
    }),
  contradictions: () => data({ contradictions: [] }),
  get_node: (args: Record<string, unknown>) =>
    args.id === "n1"
      ? data({
          id: "n1",
          name: "Prices",
          labels: ["Decision"],
          text: "Prices are kept in cents.",
          known: "verified",
          facts: [
            { id: "f1", label: "about", direction: "out", other: { id: "n2", name: "shop" } },
          ],
        })
      : data({ id: "n2", name: "shop", labels: ["Project"], text: "The shop project.", facts: [] }),
};

let workerWait = 0;
let ui: string;
let dir: string;
let repo: string;
let server: WebServer;
let api: WebApi;
let devices: DeviceStore;
let chatTurns: FakeTurn[];
let page: Page;
let problems: string[];

describe.skipIf(!browser)("the web interface in a browser", { timeout: 90_000 }, () => {
  beforeAll(async () => {
    ui = mkdtempSync(join(tmpdir(), "ga-ui-build-"));
    await build({
      configFile: join(import.meta.dirname, "../../ui/vite.config.ts"),
      logLevel: "silent",
      build: { outDir: ui, emptyOutDir: true },
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    rmSync(ui, { recursive: true, force: true });
    // Closing the browser takes a while on a busy machine.
  }, 30_000);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ga-ui-"));
    repo = join(dir, "project");
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(repo, "README.md"), "# Shop\n");
    git("add", "-A");
    git("commit", "-q", "-m", "start");
    workerWait = 0;
    const provider = runProvider();
    delete process.env.AGENT_PERMISSIONS;
    chatTurns = [[{ say: "Hello." }]];
    let turnIndex = 0;
    let enabled = true;
    api = new WebApi({
      session: () =>
        AgentSession.start({
          config,
          vault: new FakeVault(MEMORY),
          store: new SessionStore(join(dir, "sessions"), [config.agentKey]),
          cwd: repo,
          makeModel: () =>
            new FakeModel({
              turns: [
                (context) => {
                  const script = chatTurns[Math.min(turnIndex++, chatTurns.length - 1)] ?? [];
                  return typeof script === "function" ? script(context) : script;
                },
              ],
            }),
        }),
      orchestrator: (settings, extra) =>
        Promise.resolve(
          new Orchestrator({
            provider,
            project: { name: "shop", path: repo },
            projectRoot: repo,
            dataDir: join(dir, "data"),
            metrics: false,
            mode: settings.mode ?? "controlled",
            maxWorkers: settings.workers ?? 2,
            ...extra,
          }),
        ),
      providers: {
        list: () =>
          Promise.resolve([
            {
              id: "fake",
              name: "Fake",
              enabled: enabled,
              ready: enabled,
              detail: "Signed in.",
              usage: {
                limits: [{ label: "Session", used: 0.42, resets: "in 3 h" }],
                note: "Your Fake plan",
                at: new Date().toISOString(),
              },
            },
          ]),
        setEnabled: (id, on) => {
          if (id !== "fake") return undefined;
          enabled = on;
          return on ? "fake is switched on." : "fake is switched off.";
        },
      },
    });
    devices = new DeviceStore(join(dir, "web", "devices.json"));
    server = await startWebServer({ port: 0, devices, version: "test", api, ui });
    if (!browser) throw new Error("no browser");
    page = await (await browser.newContext()).newPage();
    problems = [];
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(message.text());
    });
    page.on("pageerror", (error) => {
      problems.push(error.message);
    });
  });

  afterEach(async () => {
    await page.context().close();
    await api.close();
    await server.close();
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows may hold a just-used folder for a moment.
    }
    // Nothing went wrong in the page: no script error, no refused resource.
    expect(problems.join("\n")).toBe("");
  });

  /** Opens the interface paired, as the link `grafeno-agent web` prints does. */
  async function open(): Promise<void> {
    await page.goto(server.pairingLink());
    await page.getByText("Write what you want done in project.").waitFor();
    expect(page.url()).toBe(server.url);
  }

  /** What has the focus: its tag and the start of its text (run in the page, hence a string). */
  const focused = () =>
    page.evaluate<string>(
      `(() => { const el = document.activeElement; return el ? el.tagName.toLowerCase() + ":" + (el.textContent ?? "").trim().slice(0, 40) : ""; })()`,
    );

  it("runs a turn with a tool call and an approval, from the keyboard alone", async () => {
    chatTurns = [
      [{ call: "write_file", input: { path: "yes.txt", content: "ok\n" } }, { say: "Wrote it." }],
    ];
    await open();
    // The message box has the focus from the start.
    expect(await page.evaluate<string>("document.activeElement?.id")).toBe("message");
    await page.keyboard.type("Write yes.txt");
    await page.keyboard.press("Enter");
    const approval = page.getByRole("region", { name: /The agent wants to run/ });
    await approval.waitFor();
    await expect.poll(focused).toBe("h2:The agent wants to run: write_file yes.t");
    expect(await approval.locator("pre").textContent()).toContain("write yes.txt (2 lines)");
    expect(await page.getByRole("status").last().textContent()).toBe("Waiting for your answer.");
    expect(existsSync(join(repo, "yes.txt"))).toBe(false);
    await page.keyboard.press("Tab");
    expect(await focused()).toBe("button:Deny");
    await page.keyboard.press("Tab");
    expect(await focused()).toBe("button:Allow");
    await page.keyboard.press("Enter");
    await page.getByText("Wrote it.").waitFor();
    await approval.waitFor({ state: "detached" });
    expect(readFileSync(join(repo, "yes.txt"), "utf8")).toBe("ok\n");
    expect(await page.locator(".tool summary").textContent()).toBe("Done write_file yes.txt");
    expect(await focused()).toBe("textarea:");
    // The tool's result opens from the keyboard too.
    await page.locator(".tool summary").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => page.locator(".tool pre").textContent()).toContain("Created yes.txt");
  });

  it("denies a call, and the agent goes on without it", async () => {
    chatTurns = [
      [
        { call: "write_file", input: { path: "no.txt", content: "no\n" } },
        { say: "It was refused." },
      ],
    ];
    await open();
    await page.getByRole("textbox", { name: "Message" }).fill("Write no.txt");
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByRole("button", { name: "Deny" }).click();
    await page.getByText("It was refused.").waitFor();
    expect(existsSync(join(repo, "no.txt"))).toBe(false);
    expect(await page.locator(".tool.failed summary").textContent()).toBe(
      "Failed write_file no.txt",
    );
  });

  it("stops a turn with Escape, and with the Stop button", async () => {
    chatTurns = [[{ wait: 30_000 }, { say: "Too late." }]];
    await open();
    await page.keyboard.type("Take your time");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Stop" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByText("Stopped.").waitFor();
    await page.getByRole("button", { name: "Send" }).waitFor();

    await page.keyboard.type("Again");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Stop" }).click();
    await expect.poll(() => page.getByText("Stopped.").count()).toBe(2);
    expect(await page.getByText("Too late.").count()).toBe(0);
  });

  it("keeps the conversation and a waiting question across a reload", async () => {
    chatTurns = [
      [{ say: "First answer." }],
      [{ call: "write_file", input: { path: "later.txt", content: "l\n" } }, { say: "Later." }],
    ];
    await open();
    await page.keyboard.type("Hello");
    await page.keyboard.press("Enter");
    await page.getByText("First answer.").waitFor();
    await page.keyboard.type("Write later.txt");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Allow" }).waitFor();

    await page.reload();
    await page.getByText("First answer.").waitFor();
    // Once in the conversation (its title shows in the sidebar and the header too).
    const log = page.getByRole("log");
    expect(await log.getByText("Hello", { exact: true }).count()).toBe(1);
    // The question still waits, and answering it after the reload finishes the turn.
    await page.getByRole("button", { name: "Allow" }).click();
    await page.getByText("Later.", { exact: true }).waitFor();
    expect(existsSync(join(repo, "later.txt"))).toBe(true);
    expect(await log.getByText("Write later.txt", { exact: true }).count()).toBe(1);
  });

  it("changes the session's permission mode: skip runs without asking", async () => {
    chatTurns = [
      [{ call: "write_file", input: { path: "s.txt", content: "s\n" } }, { say: "Done." }],
    ];
    await open();
    await page.getByRole("combobox", { name: "Permissions" }).selectOption("skip");
    await expect
      .poll(
        async () =>
          ((await api.route("GET", "/api/state", {})).body as { permissions: unknown }).permissions,
      )
      .toEqual({ mode: "skip", scope: "session" });
    await page.keyboard.press("Tab");
    await page.getByRole("textbox", { name: "Message" }).fill("Write s.txt");
    await page.keyboard.press("Enter");
    await page.getByText("Done.", { exact: true }).waitFor();
    expect(existsSync(join(repo, "s.txt"))).toBe(true);
    expect(await page.getByRole("button", { name: "Allow" }).count()).toBe(0);
  });

  it("lists the project's conversations in the sidebar and takes one up", async () => {
    chatTurns = [[{ say: "**Hello** with `code`." }]];
    await open();
    await page.keyboard.type("First question");
    await page.keyboard.press("Enter");
    await page.getByText("code", { exact: true }).waitFor();
    expect(await page.getByRole("heading", { level: 1 }).textContent()).toBe("First question");
    // The reply's Markdown, shown as such.
    expect(await page.locator(".message.assistant strong").textContent()).toBe("Hello");
    const sidebar = page.getByRole("navigation", { name: "Sidebar" });
    await sidebar.getByRole("button", { name: "New conversation" }).click();
    await page.getByText("Write what you want done in project.").waitFor();
    const listed = page.getByRole("list", { name: "Conversations in project" });
    await listed.getByRole("button", { name: "First question" }).click();
    await page.getByRole("log").getByText("First question").waitFor();
    expect(await page.getByRole("heading", { level: 1 }).textContent()).toBe("First question");
    expect(
      await listed.getByRole("button", { name: "First question" }).getAttribute("aria-current"),
    ).toBe("page");
    // Searched by its title.
    await sidebar.getByRole("button", { name: "Search" }).click();
    await page.getByRole("searchbox", { name: "Search conversations" }).fill("nothing like it");
    await listed.getByText("Nothing matches.").waitFor();
  });

  it("shows the environment, the context and the project's changes; folds a turn's actions", async () => {
    writeFileSync(join(repo, "README.md"), "# Shop!\n");
    writeFileSync(join(repo, "new.txt"), "n\n");
    chatTurns = [
      [
        { call: "read_file", input: { path: "README.md" } },
        { call: "list_files", input: {} },
        { say: "Read." },
      ],
    ];
    await open();
    const panel = page.getByRole("complementary", { name: "Environment" });
    await panel.getByText("main", { exact: true }).waitFor();
    await expect.poll(() => panel.locator(".changes summary").textContent()).toBe(" 2 files +1 −1");
    await panel.locator(".changes summary").click();
    await panel.getByText("new.txt").waitFor();
    await page.keyboard.press("Tab");
    await page.getByRole("textbox", { name: "Message" }).fill("Look");
    await page.keyboard.press("Enter");
    await page.getByText("Read.").waitFor();
    await page.getByText("Ran 2 actions").waitFor();
    // The fake model says no context size: the panel says the turn, and that.
    await panel.getByText("1 turn · the provider did not say how full the context is.").waitFor();
    await page.getByRole("button", { name: "Hide the side panel" }).click();
    expect(await page.getByRole("complementary", { name: "Environment" }).count()).toBe(0);
  });

  /** The state of a task in the run shown, as its badge says. */
  const taskState = (id: string) => page.locator(`tr[data-task="${id}"] .badge`).textContent();
  const runState = () => page.locator(".run-view > p .badge").textContent();

  it("plans and starts a run, and its tasks change live until it completes", async () => {
    await open();
    await page.getByRole("button", { name: "Runs" }).click();
    await page.getByText("No runs in this project yet.").waitFor();
    await page.getByText("New run").click();
    await page.getByRole("textbox", { name: "What to build" }).fill("Two files");
    await page.getByRole("button", { name: "Plan it" }).click();
    await page.getByRole("heading", { name: "Plan: Two files" }).waitFor();
    expect(await page.locator(".plan tbody tr").count()).toBe(2);
    await page.getByRole("button", { name: "Start the run" }).click();
    await page.getByRole("heading", { name: "Two files" }).waitFor();
    await expect.poll(() => taskState("alpha"), { timeout: 30_000 }).toBe("completed");
    await expect.poll(() => taskState("beta"), { timeout: 30_000 }).toBe("completed");
    await expect.poll(runState, { timeout: 30_000 }).toBe("completed");
    expect(await page.locator(".run-item .badge").first().textContent()).toBe("completed");
    await page.getByText("Report").click();
    await expect
      .poll(() => page.locator(".run-view details pre").textContent())
      .toMatch(/^Run run-/);
  });

  it("pauses a run from the page, resumes it, and cancels another", async () => {
    workerWait = 2000;
    await open();
    await page.getByRole("button", { name: "Runs" }).click();
    const plan = async () => {
      await page.getByRole("textbox", { name: "What to build" }).fill("Two files");
      await page.getByRole("spinbutton", { name: "Workers" }).fill("1");
      await page.getByRole("button", { name: "Plan it" }).click();
      await page.getByRole("button", { name: "Start the run" }).click();
    };
    await page.getByText("New run").click();
    await plan();
    await expect.poll(() => taskState("alpha"), { timeout: 30_000 }).toBe("running");
    await page.getByRole("button", { name: "Pause" }).click();
    await expect.poll(runState, { timeout: 30_000 }).toBe("paused");
    expect(await taskState("beta")).not.toBe("completed");
    await page.getByRole("button", { name: "Resume" }).click();
    await expect.poll(runState, { timeout: 30_000 }).toBe("completed");

    workerWait = 20_000;
    // One run at a time: the page waits until the server has let go of the first.
    await plan();
    await expect.poll(() => page.locator(".run-item").count()).toBe(2);
    await expect.poll(() => taskState("alpha"), { timeout: 30_000 }).toBe("running");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(runState, { timeout: 30_000 }).toBe("cancelled");
    await expect.poll(() => page.locator(".run-item").count()).toBe(2);
  });

  it("decides a task held in review from the page, with a note", async () => {
    const orchestrator = new Orchestrator({
      provider: runProvider(),
      project: { name: "shop", path: repo },
      projectRoot: repo,
      dataDir: join(dir, "data"),
      metrics: false,
    });
    const held = orchestrator.store.createRun(
      "Held for a person",
      { goal: "g", risks: [], tasks: [PLAN.tasks[0] as never] },
      ["alpha"],
    );
    for (const to of ["ready", "running", "review"] as const) {
      orchestrator.store.transition(held.id, "alpha", to, {
        reason: "the leader still asks for changes",
      });
    }
    orchestrator.close();
    await open();
    await page.getByRole("button", { name: "Runs" }).click();
    await page.getByRole("button", { name: /Held for a person/ }).click();
    await page.getByText("the leader still asks for changes").waitFor();
    await page
      .getByRole("textbox", { name: "Note for the record or the next attempt" })
      .fill("Use a header");
    await page.getByRole("button", { name: "Send it back" }).click();
    await expect.poll(() => taskState("alpha")).toBe("ready");
    expect(await page.getByRole("button", { name: "Approve and merge" }).count()).toBe(0);
  });

  it("shows each provider's usage as /usage does, and switches one off", async () => {
    await open();
    await page.getByRole("button", { name: "Providers" }).click();
    await page.getByRole("heading", { name: "Fake" }).waitFor();
    expect(await page.locator("meter").getAttribute("value")).toBe("0.42");
    expect(await page.locator(".limit").textContent()).toBe("Session42% resets in 3 h");
    await page.getByText("Your Fake plan").waitFor();
    await page.getByRole("heading", { name: /^This session \(/ }).waitFor();
    const toggle = page.getByRole("switch", { name: "Switched on" });
    expect(await toggle.isChecked()).toBe(true);
    await toggle.uncheck();
    await page.getByText("fake is switched off.").waitFor();
    // Not ready any more, it is folded with the others.
    await page.getByText("Not ready here (1)").click();
    await expect.poll(() => toggle.isChecked()).toBe(false);
    expect(await page.locator(".provider .badge").first().textContent()).toBe("not ready");
  });

  it("shows the palace: a room, what is known there, the health, and a memory with its history", async () => {
    await open();
    await page
      .getByRole("navigation", { name: "Sidebar" })
      .getByRole("button", { name: "Memory" })
      .click();
    await page.getByRole("button", { name: /General/ }).click();
    await page.getByRole("heading", { name: "Room: General" }).waitFor();
    expect(await page.locator(".reflection p").first().textContent()).toBe(
      "2 memories, 3 facts · 1 verified · 1 with no source · 0 uncertain · 0 conflicts · 1 gaps · 0 out of date",
    );
    await page.getByText("Prices: which currency (open question)").waitFor();
    await page.getByText("Used with: Checkout").waitFor();
    await page.getByText("What the agent reads when it enters").click();
    expect(await page.locator(".room pre").textContent()).toContain("Prices are kept in cents.");
    await page.getByText("1 likely duplicates").waitFor();
    await page.getByText("22 nodes, 26 facts").waitFor();
    await page.getByRole("searchbox", { name: "Search memory" }).fill("prices");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: /Prices/ }).click();
    await page.getByRole("heading", { name: "Prices", exact: true }).waitFor();
    expect(await page.locator(".node .muted").first().textContent()).toBe("Decision · verified");
    await page.getByText("Prices was recorded").waitFor();
    await page.getByText("In 1 engram: used together with other memories.").waitFor();
    await page.getByRole("button", { name: "shop", exact: true }).click();
    await page.getByRole("heading", { name: "shop", exact: true, level: 3 }).last().waitFor();
    await page.getByText("The shop project.").waitFor();
  });

  it("says how to pair a browser that is not, and a link already used", async () => {
    await page.goto(server.url);
    await page.getByText("This browser is not paired").waitFor();
    const link = server.pairingLink();
    const other = await (await browser?.newContext())?.newPage();
    await other?.goto(link);
    await other?.getByText("Write what you want done").waitFor();
    await other?.context().close();
    // The same link again: used.
    await page.goto(link);
    await page.getByText("That pairing link was used, expired, or is wrong.").waitFor();
    // The server refused the code: the browser logs the 403 itself.
    problems = problems.filter((p) => !/403|401/.test(p));
  });
});
