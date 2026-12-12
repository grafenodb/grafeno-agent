import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { build } from "vite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentSession } from "../../src/app/session.js";
import type { Config } from "../../src/config.js";
import { FakeModel, type FakeTurn } from "../../src/model/index.js";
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
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ga-ui-"));
    repo = join(dir, "project");
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "README.md"), "# Shop\n");
    delete process.env.AGENT_PERMISSIONS;
    chatTurns = [[{ say: "Hello." }]];
    let turnIndex = 0;
    api = new WebApi({
      session: () =>
        AgentSession.start({
          config,
          vault: new FakeVault(),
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
      orchestrator: () => Promise.reject(new Error("no runs in these tests")),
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
    expect(problems).toEqual([]);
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
    expect(await page.getByText("Hello", { exact: true }).count()).toBe(1);
    // The question still waits, and answering it after the reload finishes the turn.
    await page.getByRole("button", { name: "Allow" }).click();
    await page.getByText("Later.", { exact: true }).waitFor();
    expect(existsSync(join(repo, "later.txt"))).toBe(true);
    expect(await page.getByText("Write later.txt", { exact: true }).count()).toBe(1);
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
