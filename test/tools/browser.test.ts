import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ToolRegistry } from "../../src/agent/tools.js";
import { BrowserDriver, browserTools, isLocal } from "../../src/tools/browser.js";

const PAGE = `<!doctype html><html><head><title>Shop</title>
<style>button { font-size: 18px; padding: 8px 14px; }</style></head>
<body><main>
<h1>Cart</h1>
<label>Coupon <input id="coupon"></label>
<button id="apply" onclick="document.getElementById('out').textContent = 'Applied: ' + document.getElementById('coupon').value">Apply</button>
<button onclick="console.error('boom')">Break</button>
<p id="out">Nothing yet</p>
</main></body></html>`;

let server: Server;
let url: string;
const driver = new BrowserDriver({ headless: true });
const registry = new ToolRegistry(browserTools(driver), () => false);
const signal = new AbortController().signal;
let n = 0;
const call = (name: string, input: Record<string, unknown> = {}) =>
  registry.call({ id: String(++n), name, input }, signal);

/** The ref of the first line of the tree that has these words. */
function refOf(tree: string, words: string): string {
  const line = tree.split("\n").find((l) => l.includes(words));
  const ref = /\[ref=([\w-]+)\]/.exec(line ?? "")?.[1];
  if (!ref) throw new Error(`No ref for ${words} in:\n${tree}`);
  return ref;
}

beforeAll(async () => {
  server = createServer((_, res) => {
    res.writeHead(200, { "Content-Type": "text/html" }).end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
});

afterAll(async () => {
  await driver.close();
  await new Promise((resolve) => server.close(resolve));
});

describe("the browser tools", { timeout: 60_000 }, () => {
  it("are a group loaded on demand", () => {
    expect(registry.tools.map((t) => t.name)).toEqual(["load_tools"]);
    expect(registry.everyTool.map((t) => t.name)).toContain("browser_click");
  });

  it("open a local page, type and click on what the tree names, and read the result", async () => {
    // Called by name, a tool of the group loads it.
    const opened = await call("browser_open", { url });
    expect(opened.isError).toBeUndefined();
    expect(opened.content).toContain("Page: Shop");
    expect(opened.content).toContain('button "Apply"');
    const typed = await call("browser_type", {
      ref: refOf(opened.content, "textbox"),
      text: "SAVE10",
    });
    expect(typed.content).toContain("Typed into");
    await call("browser_click", { ref: refOf(opened.content, 'button "Apply"') });
    const tree = (await call("browser_snapshot")).content;
    expect(tree).toContain("Applied: SAVE10");
  });

  it("reports the errors a page logs", async () => {
    const tree = (await call("browser_snapshot")).content;
    const clicked = await call("browser_click", { ref: refOf(tree, 'button "Break"') });
    expect(clicked.content).toContain("console: boom");
  });

  it("measures elements and pictures the page for design checks", async () => {
    const tree = (await call("browser_snapshot", { boxes: true })).content;
    expect(tree).toMatch(/\[box=\d+,\d+,\d+,\d+\]/);
    const measured = await call("browser_inspect", { refs: [refOf(tree, 'button "Apply"')] });
    const read = JSON.parse(measured.content) as {
      elements: { visible: boolean; text: string; styles: Record<string, string> }[];
    };
    expect(read.elements[0]).toMatchObject({ visible: true, text: "Apply" });
    expect(read.elements[0]?.styles["font-size"]).toBe("18px");
    const shot = await call("browser_screenshot");
    expect(shot.images?.[0]?.mediaType).toBe("image/jpeg");
    expect((await call("browser_resize", { width: 390, height: 844 })).content).toContain(
      "390×844",
    );
  });

  it("shows each action with a pointer that keeps out of the pictures", async () => {
    const shown = new BrowserDriver({ headless: true, marks: true });
    const tools = new ToolRegistry(browserTools(shown), () => false);
    const use = (name: string, input: Record<string, unknown> = {}) =>
      tools.call({ id: String(++n), name, input }, signal);
    try {
      const tree = (await use("browser_open", { url })).content;
      await use("browser_click", { ref: refOf(tree, 'button "Apply"') });
      const pointer = () =>
        shown.page?.evaluate('document.getElementById("__grafeno_agent_pointer") !== null');
      expect(await pointer()).toBe(true);
      expect((await use("browser_screenshot")).images).toHaveLength(1);
      expect(await pointer()).toBe(false);
    } finally {
      await shown.close();
    }
  });

  it("asks before another site, and acts freely only on this computer's pages", async () => {
    expect(isLocal("http://localhost:5173/")).toBe(true);
    expect(isLocal("http://127.0.0.1:7820/")).toBe(true);
    expect(isLocal("http://app.localhost/")).toBe(true);
    expect(isLocal("https://example.com/")).toBe(false);
    // The registry's approver says no: a site outside is not opened.
    const refused = await call("browser_open", { url: "https://example.com/" });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain("did not allow");
    expect((await call("browser_open", { url: "file:///etc/passwd" })).isError).toBe(true);
  });

  it("closes", async () => {
    expect((await call("browser_close")).content).toContain("closed");
    expect((await call("browser_snapshot")).isError).toBe(true);
  });
});
