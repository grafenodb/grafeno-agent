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
import { ScheduleStore } from "../../src/schedules.js";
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
let dataBefore: string | undefined;

/** What a test reads of an element's size and scroll (the tests have no DOM types). */
interface Box {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly clientWidth: number;
  readonly scrollWidth: number;
}

let page: Page;
let problems: string[];
let multiProviders = false;
/** The projects registered: none, unless a test registers the folder. */
let registered: {
  name: string;
  path: string;
  namespace: string;
  added: string;
  folders?: string[];
}[] = [];
/** Whether what an earlier "Old" project left was cleared. */
let cleared = false;
let engramsAsked: string[] = [];
/** The last project made from the page. */
let added:
  | { path: string | undefined; name: string | undefined; folders: readonly string[] | undefined }
  | undefined;
/** The leader and team saved from the page, and the settings the last plan was made with. */
let crew = { leader: "", team: "" };
let planSettings: unknown;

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
    // Attached files go to the data folder: the test's own.
    dataBefore = process.env.GRAFENO_AGENT_DATA;
    process.env.GRAFENO_AGENT_DATA = join(dir, "data");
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
    const otherProvider: Provider = { ...runProvider(), id: "other", name: "Other" };
    multiProviders = false;
    registered = [];
    engramsAsked = [];
    added = undefined;
    crew = { leader: "", team: "" };
    planSettings = undefined;
    delete process.env.AGENT_PERMISSIONS;
    chatTurns = [[{ say: "Hello." }]];
    let turnIndex = 0;
    let enabled = true;
    let auto = false;
    let members: string[] = [];
    let models: Record<string, string[]> = {};
    api = new WebApi({
      extensions: {
        list: () =>
          Promise.resolve({
            skills: [],
            skillProblems: [],
            servers: [],
            serverProblems: [],
            plugins: [
              {
                id: "github",
                name: "GitHub",
                description: "Issues and pull requests.",
                enabled: true,
                ready: true,
                detail: "Signed in.",
                connect: "gh auth login",
                terms: [],
              },
              {
                id: "gitlab",
                name: "GitLab",
                description: "Issues and merge requests.",
                enabled: false,
                ready: false,
                detail: "glab is not signed in.",
                connect: "glab auth login",
                terms: [],
              },
            ],
          }),
        run: () => Promise.resolve({ code: 0, lines: [] }),
      },
      schedules: new ScheduleStore(join(dir, "schedules.json")),
      // A week as the ledger keeps it: two agents, one of them without token counts.
      usage: () => [
        {
          at: new Date().toISOString(),
          provider: "fake",
          model: "fake-large",
          project: repo,
          source: "chat",
          input: 12_000,
          output: 3_000,
          cacheRead: 0,
          cacheWrite: 0,
          cost: 0.42,
          reported: true,
        },
        {
          at: new Date().toISOString(),
          provider: "acp",
          source: "run",
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reported: false,
        },
      ],
      session: () =>
        AgentSession.start({
          config,
          vault: new FakeVault(MEMORY),
          store: new SessionStore(join(dir, "sessions"), [config.agentKey]),
          cwd: repo,
          provider,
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
      team: {
        read: () => ({ ...crew }),
        save: (choice) => {
          crew = { ...crew, ...choice };
        },
      },
      orchestrator: (settings, extra) => {
        planSettings = settings;
        return Promise.resolve(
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
        );
      },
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
            ...(multiProviders
              ? [{ id: "other", name: "Other", enabled: true, ready: true, detail: "Signed in." }]
              : []),
          ]),
        setEnabled: (id, on) => {
          if (id !== "fake") return undefined;
          enabled = on;
          return on ? "fake is switched on." : "fake is switched off.";
        },
      },
      graph: {
        read: (project) =>
          Promise.resolve({
            namespace: project === null ? "shared" : "shop",
            nodes: [
              { id: "n1", labels: ["Decision"], title: "Prices are in cents", importance: 0.9 },
              { id: "n2", labels: ["Fact"], title: "Checkout uses Stripe" },
              { id: "n3", labels: ["Fact"], title: "Refunds take a week" },
            ],
            edges: [{ id: "e1", label: "supports", from: "n1", to: "n2", past: false }],
            hyperedges: [
              {
                id: "h1",
                label: "decided_together",
                members: [
                  { node: "n1", role: "decision" },
                  { node: "n3", role: "" },
                ],
                past: false,
              },
            ],
            truncated: false,
          }),
        engrams: (_project, node) => {
          engramsAsked.push(node);
          return Promise.resolve([
            {
              id: "g1",
              members: ["n1", "n3"],
              strength: 0.62,
              activations: 4,
              origin: "coactivation",
            },
          ]);
        },
      },
      projects: {
        list: () => registered,
        add: (path, name, folders) => {
          added = { path, name, folders };
          const entry = {
            name: name ?? "project",
            path: path ?? join(dir, "own"),
            namespace: "test",
            added: "",
          };
          registered = [...registered, entry];
          return entry;
        },
        // "Old" was here before: its conversations are left until cleared.
        leftovers: (path, name) =>
          name === "Old" && !cleared
            ? { sessions: 2, runs: false, namespace: "test--old", name: "Old", path: path ?? dir }
            : undefined,
        clearLeftovers: () => {
          cleared = true;
          return Promise.resolve();
        },
        setFolders: (name, folders) => {
          const found = registered.find((p) => p.name === name);
          if (!found) throw new Error(`No project is named ${name}.`);
          const changed = { ...found, folders: [...folders] };
          registered = registered.map((p) => (p === found ? changed : p));
          return changed;
        },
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
          id === "fake" ? provider : id === "other" ? otherProvider : undefined,
        activeProvider: () => provider,
        modelsFor: () => Promise.resolve([{ id: "mid", name: "Mid" }]),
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
    if (dataBefore === undefined) delete process.env.GRAFENO_AGENT_DATA;
    else process.env.GRAFENO_AGENT_DATA = dataBefore;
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

  it("keeps the conversation usable at a narrow browser width", async () => {
    await page.setViewportSize({ width: 640, height: 480 });
    await open();
    expect(
      await page.evaluate<string>(
        "getComputedStyle(document.querySelector('.side-panel')).display",
      ),
    ).toBe("none");
    expect(
      await page.evaluate<number>("document.querySelector('.main').getBoundingClientRect().height"),
    ).toBeGreaterThan(200);
    expect(await page.getByRole("textbox", { name: "Message" }).isVisible()).toBe(true);
    await page.setViewportSize({ width: 320, height: 320 });
    expect(
      await page.evaluate<number>("document.documentElement.scrollWidth - innerWidth"),
    ).toBeLessThanOrEqual(0);
    await page.getByRole("textbox", { name: "Message" }).scrollIntoViewIfNeeded();
    const bounds = await page.getByRole("textbox", { name: "Message" }).boundingBox();
    expect(bounds?.y).toBeGreaterThanOrEqual(0);
    expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeLessThanOrEqual(320);
  });

  it("keeps the agent, model, effort and permission selectors compact and in one row", async () => {
    await page.setViewportSize({ width: 620, height: 700 });
    await open();
    const boxes = await page.evaluate<Array<{ y: number; width: number; height: number }>>(
      "[...document.querySelectorAll('.composer-bar .pick select')].map(select => { const box = select.getBoundingClientRect(); return { y: box.y, width: box.width, height: box.height }; })",
    );
    expect(boxes).toHaveLength(4);
    expect(boxes.every((box) => box.height < 36 && box.width < 180)).toBe(true);
    expect(new Set(boxes.map((box) => Math.round(box.y))).size).toBe(1);
    await page.getByRole("combobox", { name: "Effort" }).selectOption("low");
    await expect
      .poll(
        async () =>
          ((await api.route("GET", "/api/state", {})).body as { effort: string | null }).effort,
      )
      .toBe("low");
  });

  it("opens project actions and a project dialog from the sidebar", async () => {
    await open();
    const trigger = page.getByRole("button", { name: "Project actions" });
    await trigger.click();
    // The keyboard goes into the menu: arrows move, Escape gives the focus back.
    const menu = page.getByRole("menu", { name: "Actions" });
    await expect.poll(focused).toBe("button:New conversation");
    await page.keyboard.press("ArrowDown");
    expect(await focused()).toBe("button:New project");
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowDown");
    expect(await focused()).toBe("button:New conversation");
    await page.keyboard.press("Escape");
    await expect.poll(() => menu.isVisible()).toBe(false);
    await expect.poll(focused).toBe("button:···");
    await trigger.click();
    await menu.getByRole("menuitem", { name: "New project" }).click();
    await page.getByRole("dialog").getByRole("heading", { name: "New project" }).waitFor();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    expect(await page.getByRole("dialog").count()).toBe(0);
  });

  it("makes a scheduled task, and lists it with its next run", async () => {
    await open();
    await page.getByRole("button", { name: "Scheduled" }).click();
    await page.getByRole("button", { name: "New task" }).click();
    const form = page.getByRole("form", { name: "New scheduled task" });
    await form.getByRole("textbox", { name: "Name" }).fill("Morning check");
    await form.getByRole("textbox", { name: "What to do" }).fill("Run the tests.");
    await form.getByRole("combobox", { name: "Repeat" }).selectOption("weekdays");
    await form.getByText("30 8 * * 1-5").or(form.getByText("0 9 * * 1-5")).waitFor();
    await form.getByRole("button", { name: "Save task" }).click();
    const card = page.getByRole("list", { name: "Scheduled tasks" }).getByRole("listitem");
    await card.getByRole("heading", { name: "Morning check" }).waitFor();
    expect(await card.getByText("0 9 * * 1-5").count()).toBe(1);
    await card.getByRole("switch", { name: "Morning check on" }).uncheck();
    await expect.poll(() => card.getByText("Off", { exact: true }).count()).toBe(1);
  });

  it("asks whether a new project goes on with what an earlier one of its name left", async () => {
    cleared = false;
    await open();
    await page.getByRole("button", { name: "Project actions" }).click();
    await page
      .getByRole("menu", { name: "Actions" })
      .getByRole("menuitem", { name: "New project" })
      .click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByRole("textbox", { name: "Name" }).fill("Old");
    await dialog.getByRole("button", { name: "Create project" }).click();
    await dialog.getByText("left 2 conversations").waitFor();
    expect(registered.some((p) => p.name === "Old")).toBe(false);
    await dialog.getByRole("button", { name: "Start afresh (delete them)" }).click();
    await expect.poll(() => registered.some((p) => p.name === "Old")).toBe(true);
    expect(cleared).toBe(true);
  });

  it("adds folders to a project already made", async () => {
    const extra = join(dir, "later");
    mkdirSync(extra, { recursive: true });
    registered = [{ name: "Shop", path: repo, namespace: "test", added: "" }];
    await open();
    await page.getByRole("button", { name: "PROJECTS" }).click();
    await page.getByRole("button", { name: "Shop", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Folders…" }).click();
    const dialog = page.getByRole("dialog", { name: "Folders of Shop" });
    await dialog.getByRole("textbox", { name: "Folder path" }).fill(extra);
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await dialog.getByRole("button", { name: "Save folders" }).click();
    await expect.poll(() => registered[0]?.folders).toEqual([extra]);
  });

  it("makes a project with no folder, or with several chosen in the folder picker", async () => {
    const extra = join(dir, "picked");
    mkdirSync(join(extra, "inner"), { recursive: true });
    await open();
    const newProject = async () => {
      await page.getByRole("button", { name: "Project actions" }).click();
      await page
        .getByRole("menu", { name: "Actions" })
        .getByRole("menuitem", { name: "New project" })
        .click();
      return page.getByRole("dialog", { name: "New project" });
    };
    // Only a name: a folder of its own.
    let dialog = await newProject();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Notes");
    await dialog.getByRole("button", { name: "Create project" }).click();
    await expect.poll(() => added).toEqual({ path: undefined, name: "Notes", folders: [] });
    // A typed folder, then two more picked in the window.
    dialog = await newProject();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Shop");
    await dialog.getByRole("textbox", { name: "Folder path" }).fill(repo);
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await dialog.getByRole("button", { name: "Browse…" }).click();
    const picker = page.getByRole("dialog", { name: "Choose folders" });
    // Its first listing (the home folder) in first, so it does not land on what is typed.
    await picker.getByRole("list", { name: /^Folders in / }).waitFor();
    await picker.getByRole("textbox", { name: "Folder path" }).fill(extra);
    await picker.getByRole("button", { name: "Go", exact: true }).click();
    await picker.getByRole("checkbox", { name: "This folder" }).check();
    await picker.getByRole("checkbox", { name: "Choose inner" }).check();
    await picker.getByRole("button", { name: "Add 2 folders" }).click();
    const listed = dialog.getByRole("list", { name: "The project's folders" });
    await expect.poll(() => listed.getByRole("listitem").count()).toBe(3);
    await dialog.getByRole("button", { name: "Create project" }).click();
    await expect
      .poll(() => added)
      .toEqual({ path: repo, name: "Shop", folders: [extra, join(extra, "inner")] });
  });

  it("searches providers and changes Auto mode", async () => {
    await open();
    await page.getByRole("button", { name: "Providers" }).click();
    const search = page.getByRole("searchbox", { name: "Search providers" });
    await search.fill("missing");
    await page.getByText("No providers match this search.").waitFor();
    await search.fill("Fake");
    await page.getByRole("heading", { name: "Fake", exact: true }).waitFor();
    await page.getByRole("switch", { name: "Auto mode" }).check();
    expect(await page.getByRole("switch", { name: "Auto mode" }).isChecked()).toBe(true);
  });

  it("changes the agent of a conversation already started, and it keeps the conversation", async () => {
    multiProviders = true;
    chatTurns = [[{ say: "Noted." }]];
    await open();
    await page.getByRole("textbox", { name: "Message" }).fill("Remember the plan");
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByText("Noted.").waitFor();
    const before = (
      (await api.route("GET", "/api/state", {})).body as { conversation: { id: string } }
    ).conversation.id;
    const agent = page.getByRole("combobox", { name: "Agent" });
    await expect.poll(() => agent.locator("option", { hasText: "Other" }).isDisabled()).toBe(false);
    await agent.selectOption("other");
    await expect
      .poll(
        async () =>
          ((await api.route("GET", "/api/state", {})).body as { provider: { id: string } }).provider
            .id,
      )
      .toBe("other");
    const after = (await api.route("GET", "/api/state", {})).body as {
      conversation: { id: string };
    };
    expect(after.conversation.id).toBe(before);
    await page.getByRole("log").getByText("Remember the plan").waitFor();
  });

  it("attaches files to a message: chips while it is written, shown in the conversation", async () => {
    let told = "";
    chatTurns = [
      (context) => {
        told = context.message;
        return [{ say: "Seen." }];
      },
    ];
    await open();
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );
    await page.getByLabel("Files to attach").setInputFiles([
      { name: "dot.png", mimeType: "image/png", buffer: png },
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Friday") },
    ]);
    const chips = page.getByRole("list", { name: "Files to send" });
    await expect.poll(() => chips.locator("li.ready").count()).toBe(2);
    await page.getByRole("textbox", { name: "Message" }).fill("What do they say?");
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByText("Seen.").waitFor();
    expect(told).toContain("dot.png");
    expect(told).toContain("notes.txt");
    const shown = page.getByRole("list", { name: "Attached files" });
    await shown.getByRole("img", { name: "dot.png" }).waitFor();
    await shown.getByText("notes.txt").waitFor();
    expect(await chips.count()).toBe(0);
  });

  it("opens the agent's home from the logo, and starts a conversation from it", async () => {
    await open();
    await page.getByRole("button", { name: "Grafeno Agent: home" }).click();
    await page.getByRole("heading", { name: "Grafeno Agent", level: 2 }).waitFor();
    await page.getByRole("heading", { name: "Agents" }).waitFor();
    await expect
      .poll(() => page.locator(".card .big").first().textContent())
      .toMatch(/^1 ready of 1/);
    // The week: totals, the busiest model and project, and turns without counts.
    const week = page.getByRole("article", { name: "This week" });
    await week.getByText("Billed per token").waitFor();
    expect(await week.locator(".usage-totals dd").allTextContents()).toEqual([
      "2",
      "12.0k",
      "3.0k",
      "$0.4200",
    ]);
    const models = week.getByRole("list", { name: "Models most used" });
    expect(await models.getByRole("listitem").first().textContent()).toMatch(
      /fake-large15\.0k tokens · \$0\.4200/,
    );
    await week.getByText("1 turn came from agents that do not report tokens").waitFor();
    await page.getByRole("main").getByRole("button", { name: "New conversation" }).click();
    await page.getByRole("dialog", { name: "New conversation" }).waitFor();
  });

  it("chooses the agent when creating a conversation", async () => {
    multiProviders = true;
    await open();
    await page
      .getByRole("navigation", { name: "Sidebar" })
      .getByRole("button", { name: "New conversation" })
      .click();
    const dialog = page.getByRole("dialog", { name: "New conversation" });
    await dialog.getByRole("radio", { name: "Other" }).check();
    await dialog.getByRole("button", { name: "Create conversation" }).click();
    await expect
      .poll(() => page.getByRole("combobox", { name: "Agent" }).inputValue())
      .toBe("other");
  });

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

  it("shows a command's output as it runs, and answers what it asks", async () => {
    chatTurns = [
      [
        { call: "run_command", input: { command: 'echo "Name?"; read name; echo "hi $name"' } },
        { say: "It greeted you." },
      ],
    ];
    await open();
    await page.getByRole("textbox", { name: "Message" }).fill("Ask my name");
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await expect.poll(() => page.locator(".tool-live").textContent()).toContain("Name?");
    const answer = page.getByRole("textbox", { name: "Answer the command" });
    await page.getByRole("checkbox", { name: "Hide" }).check();
    expect(await answer.getAttribute("type")).toBe("password");
    await answer.fill("Ana");
    await answer.press("Enter");
    await page.getByText("It greeted you.").waitFor();
    await expect.poll(() => page.locator(".tool pre").first().textContent()).toContain("hi Ana");
    expect(await page.getByRole("textbox", { name: "Answer the command" }).count()).toBe(0);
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

  it("lets the person scroll up while a reply is written, and follows it at the end", async () => {
    const lines = (from: number) =>
      Array.from({ length: 60 }, (_, i) => `Line ${String(from + i)}.`).join("\n\n");
    chatTurns = [[{ say: lines(1) }, { wait: 1500 }, { say: `\n\n${lines(61)}` }]];
    await open();
    await page.getByRole("textbox", { name: "Message" }).fill("Write a lot");
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByText("Line 60.").waitFor();
    const box = page.locator("main.conversation");
    // At the end while it is written.
    await expect
      .poll(() =>
        box.evaluate((e) => {
          const b = e as unknown as Box;
          return b.scrollHeight - b.scrollTop - b.clientHeight;
        }),
      )
      .toBeLessThan(16);
    // The person scrolls up with the wheel to read.
    await box.hover();
    await page.mouse.wheel(0, -100_000);
    await expect.poll(() => box.evaluate((e) => (e as unknown as Box).scrollTop)).toBe(0);
    await page.getByText("Line 120.").waitFor();
    await page.waitForTimeout(500);
    expect(await box.evaluate((e) => (e as unknown as Box).scrollTop)).toBe(0);
    // Back at the end, it follows again.
    await box.evaluate((e) => {
      const b = e as unknown as Box;
      b.scrollTop = b.scrollHeight;
    });
    expect(
      await box.evaluate((e) => {
        const b = e as unknown as Box;
        return b.scrollHeight - b.scrollTop - b.clientHeight;
      }),
    ).toBeLessThan(16);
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
    await page.getByRole("textbox", { name: "Message" }).fill("First question");
    await page.getByRole("button", { name: "Send" }).click();
    await page.getByText("code", { exact: true }).waitFor();
    expect(await page.getByRole("heading", { level: 1 }).textContent()).toBe("First question");
    // The reply's Markdown, shown as such.
    expect(await page.locator(".message.assistant strong").textContent()).toBe("Hello");
    const sidebar = page.getByRole("navigation", { name: "Sidebar" });
    await sidebar.getByRole("button", { name: "New conversation" }).click();
    await page
      .getByRole("dialog", { name: "New conversation" })
      .getByRole("button", { name: "Create conversation" })
      .click();
    await page.getByText("Write what you want done in project.").waitFor();
    const listed = page.getByRole("list", { name: "Conversations", exact: true });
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

  it("shows the project's folder whole, gives an opened page the keyboard, and names a plugin's switch", async () => {
    await open();
    const panel = page.getByRole("complementary", { name: "Environment" });
    const path = panel.locator(".env-path");
    expect(await path.textContent()).toBe(repo);
    expect(await path.evaluate((e) => (e as unknown as Box).clientWidth > 0)).toBe(true);
    // Broken over lines when it must, never cut.
    const fits = await path.evaluate((e) => {
      const b = e as unknown as Box;
      return b.scrollWidth <= b.clientWidth + 1;
    });
    expect(fits).toBe(true);
    // It may break after a separator, never inside a folder's name.
    expect(await path.locator("wbr").count()).toBe(repo.split(/[\\/]/).length - 1);
    await page.getByRole("button", { name: "Extensions" }).click();
    await page.getByRole("heading", { name: "Plugins" }).waitFor();
    // The page has the keyboard: End and PageDown scroll it, not the sidebar.
    expect(await page.evaluate("document.activeElement?.className")).toBe("page");
    const gitlab = page.getByRole("switch", { name: "Use GitLab" });
    expect(await gitlab.isDisabled()).toBe(true);
    expect(await gitlab.isChecked()).toBe(false);
    expect(await page.getByRole("switch", { name: "Use GitHub" }).isChecked()).toBe(true);
    await page.getByText("Connect first").waitFor();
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

  it("sends a message to the orchestrator: it is planned with the saved leader and team", async () => {
    crew = { leader: "fake/deep", team: "fake/mid" };
    await open();
    await page.getByRole("button", { name: "Orchestrator", exact: true }).click();
    await page.getByRole("textbox", { name: "Message" }).fill("Two files");
    await page.getByRole("button", { name: "Plan it" }).click();
    // The Runs view opens with the plan, waiting for approval: nothing runs yet.
    await page.getByRole("heading", { name: "Plan: Two files" }).waitFor();
    expect(planSettings).toMatchObject({ leader: "fake/deep", team: "fake/mid" });
    expect(await page.getByRole("button", { name: "Start the run" }).isVisible()).toBe(true);
    // The choice is kept for the next message.
    await page.reload();
    expect(
      await page
        .getByRole("button", { name: "Orchestrator", exact: true })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("chooses a run's leader and its team, and saves them as the default", async () => {
    multiProviders = true;
    await open();
    await page.getByRole("button", { name: "Runs" }).click();
    await page.getByText("New run").click();
    await page.getByText("Leader and team:").click();
    await page.getByRole("combobox", { name: "Leader" }).selectOption("other");
    // Fake works with any of its models; of Other, only Mid.
    await page
      .getByRole("group", { name: "Other models" })
      .getByRole("checkbox", { name: "Mid" })
      .check();
    await page.getByRole("checkbox", { name: /Fake any of its models/ }).check();
    await page.getByRole("button", { name: "Save as default" }).click();
    await page.getByText("Saved: runs from here and the terminal use it.").waitFor();
    expect(crew).toEqual({ leader: "other", team: "fake,other/mid" });
    await page.getByRole("textbox", { name: "What to build" }).fill("Two files");
    await page.getByRole("button", { name: "Plan it" }).click();
    await page.getByRole("heading", { name: "Plan: Two files" }).waitFor();
    expect(planSettings).toMatchObject({ leader: "other", team: "fake,other/mid" });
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
    await page.getByRole("heading", { name: "Fake", exact: true }).waitFor();
    expect(await page.locator("meter").getAttribute("value")).toBe("0.42");
    expect(await page.locator(".limit").textContent()).toBe("Session42% resets in 3 h");
    await page.getByText("Your Fake plan").waitFor();
    const toggle = page.getByRole("switch", { name: "Switched on" });
    expect(await toggle.isChecked()).toBe(true);
    await toggle.uncheck();
    await page.getByText("fake is switched off.").waitFor();
    // Switched off, it stays where it was in the list: nothing jumps under the pointer.
    await expect.poll(() => toggle.isChecked()).toBe(false);
    expect(await page.getByRole("list", { name: "Providers" }).getByRole("listitem").count()).toBe(
      1,
    );
    expect(await page.locator(".provider .badge").first().textContent()).toBe("not ready");
  });

  it("lists the memories first, and draws the one opened with a memory's facts and engrams", async () => {
    registered = [
      { name: "Shop", path: repo, namespace: "test", added: "" },
      {
        name: "A project with a rather long name of its own",
        path: join(dir, "a", "folder", "deep", "inside", "many", "others", "with", "long", "names"),
        namespace: "test-long",
        added: "",
      },
    ];
    await open();
    await page
      .getByRole("navigation", { name: "Sidebar" })
      .getByRole("button", { name: "Memory" })
      .click();
    const memories = page.getByRole("list", { name: "Memories" });
    // Every card the same size, whatever the length of its path.
    await memories.getByRole("button", { name: /No project/ }).waitFor();
    const sizes = await memories
      .locator(".memory-card")
      .evaluateAll((cards) =>
        (cards as unknown as Box[]).map(
          (c) => `${String(c.clientWidth)}x${String(c.clientHeight)}`,
        ),
      );
    expect(sizes.length).toBeGreaterThan(1);
    expect(new Set(sizes).size).toBe(1);
    await memories.getByRole("button", { name: /No project/ }).click();
    await page.getByRole("heading", { name: "No project", level: 2 }).waitFor();
    await page.getByRole("img", { name: "The memory's graph: 3 memories" }).waitFor();
    // Drawn by the GPU: a WebGL canvas.
    await expect
      .poll(() =>
        page.evaluate(
          `[...document.querySelectorAll(".graph-canvas canvas")].some((c) => c.getContext("webgl2") !== null || c.getContext("webgl") !== null)`,
        ),
      )
      .toBe(true);
    // Found by its title: its facts, its group facts and its engrams.
    await page.getByRole("searchbox", { name: "Find a memory in the graph" }).fill("prices");
    await page.keyboard.press("Enter");
    const panel = page.getByRole("complementary");
    await panel.getByRole("heading", { name: "Prices are in cents" }).waitFor();
    await panel.getByText("supports").waitFor();
    await panel.getByText(/decided_together/).waitFor();
    await panel.getByText("62% · coactivation · 4 uses: Refunds take a week").waitFor();
    expect(engramsAsked).toEqual(["n1"]);
    // Another memory from its facts.
    await panel.getByRole("button", { name: "Checkout uses Stripe" }).click();
    await panel.getByRole("heading", { name: "Checkout uses Stripe" }).waitFor();
    await page.getByRole("button", { name: "← Memories" }).click();
    await memories.waitFor();
  });

  it("shows the palace: a room, what is known there, the health, and a memory with its history", async () => {
    registered = [{ name: "shop", path: repo, namespace: "shop", added: "" }];
    await open();
    await page
      .getByRole("navigation", { name: "Sidebar" })
      .getByRole("button", { name: "Memory" })
      .click();
    // The memories first; the conversation's own opens its graph, palace and search.
    await page
      .getByRole("list", { name: "Memories" })
      .getByRole("button", { name: /shop/ })
      .click();
    await page.getByRole("img", { name: "The memory's graph: 3 memories" }).waitFor();
    await page.getByText("3 memories · 1 facts · 1 group facts").waitFor();
    await page.getByText("Palace, search and health").click();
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
