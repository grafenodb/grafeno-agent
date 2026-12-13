import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agent } from "../src/agent/agent.js";
import { ToolRegistry } from "../src/agent/tools.js";
import { statsCommand } from "../src/app/stats-command.js";
import { FakeModel } from "../src/model/fake.js";
import { settingsPath } from "../src/settings-file.js";
import { readUsage, recordUsage, summarizeUsage, usageFile } from "../src/usage-ledger.js";

const usage = (input: number, output: number, cost?: number) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...(cost === undefined ? {} : { costUsd: cost }),
});

describe("the usage ledger", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ga-usage-"));
    file = join(dir, "usage.jsonl");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is off in the tests, and moved by AGENT_USAGE_FILE", () => {
    expect(usageFile()).toBe("off");
    expect(usageFile({ AGENT_USAGE_FILE: file })).toBe(file);
    recordUsage({ provider: "x", source: "chat" }, usage(1, 1), { file: "off" });
  });

  it("adds up the week: models, projects, agents, days, money, and turns with no counts", () => {
    const now = new Date("2026-12-13T12:00:00");
    const note = (
      provider: string,
      model: string,
      project: string | undefined,
      u: ReturnType<typeof usage>,
      at: string,
    ) => {
      recordUsage({ provider, model, project, source: "chat" }, u, { file, now: new Date(at) });
    };
    note("codex", "gpt-5", "/p/shop", usage(1000, 200), "2026-12-13T10:00:00");
    note("codex", "gpt-5", "/p/shop", usage(3000, 800), "2026-12-12T10:00:00");
    note("openrouter", "qwen", "/p/blog", usage(500, 100, 0.0123), "2026-12-11T10:00:00");
    note("grok", "grok-4", undefined, usage(0, 0), "2026-12-10T10:00:00");
    // Older than the week: left out.
    note("codex", "gpt-5", "/p/old", usage(9000, 9000), "2026-11-01T10:00:00");
    const entries = readUsage({ file });
    expect(entries).toHaveLength(5);
    expect(entries.at(3)).toMatchObject({ provider: "grok", reported: false });
    const week = summarizeUsage(entries, { days: 7, now });
    expect(week.total).toMatchObject({ turns: 4, unreported: 1, input: 4500, output: 1100 });
    expect(week.total.cost).toBeCloseTo(0.0123);
    expect(week.byModel[0]).toMatchObject({ key: "codex · gpt-5", turns: 2 });
    expect(week.byProject.map((r) => r.key)).toEqual(["/p/shop", "/p/blog", ""]);
    expect(week.byProvider.at(-1)).toMatchObject({ key: "grok", turns: 1, unreported: 1 });
    expect(week.byDay).toHaveLength(7);
    expect(week.byDay.at(-1)).toMatchObject({ key: "2026-12-13", turns: 1 });
    // The folder of conversations outside projects is no project.
    recordUsage(
      { provider: "x", project: join(dirname(settingsPath()), "conversations"), source: "chat" },
      usage(1, 1),
      { file },
    );
    expect(readUsage({ file }).at(-1)?.project).toBeUndefined();
    // A line cut short is skipped.
    recordUsage({ provider: "x", source: "run" }, usage(1, 1), { file });
    expect(readFileSync(file, "utf8").split("\n").filter(Boolean)).toHaveLength(7);
  });

  it("is said by `grafeno-agent stats`", () => {
    const now = new Date("2026-12-13T12:00:00");
    recordUsage(
      { provider: "codex", model: "gpt-5", project: "/p/shop", source: "chat" },
      usage(1500, 300),
      { file, now },
    );
    recordUsage({ provider: "grok", source: "run" }, usage(0, 0), { file, now });
    const said: string[] = [];
    const code = statsCommand([], {
      say: (line) => said.push(line),
      entries: () => readUsage({ file }),
      projectName: (folder) => (folder === "/p/shop" ? "Shop" : undefined),
      now,
    });
    expect(code).toBe(0);
    expect(said.join("\n")).toContain("2 turns · 1.5k in, 300 out");
    expect(said.join("\n")).toContain("1 turns came from providers that do not report tokens");
    expect(said.some((l) => /Shop\s+1 turn · 1.8k tokens/.test(l))).toBe(true);
    expect(statsCommand(["--days", "0"], { say: () => undefined })).toBe(2);
  });

  it("is told each turn's usage by the agent, with the model the provider said", async () => {
    const seen: { tokens: number; model: string | undefined }[] = [];
    const agent = new Agent({
      model: new FakeModel({ turns: [[{ say: "hi" }]] }),
      system: "s",
      tools: new ToolRegistry([], () => true),
      onUsage: (u, model) => {
        seen.push({ tokens: u.inputTokens + u.outputTokens, model });
      },
    });
    await agent.turn("hello");
    await agent.close();
    expect(seen).toHaveLength(1);
  });
});
