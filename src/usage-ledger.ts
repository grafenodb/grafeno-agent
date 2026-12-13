/**
 * What each turn spent, as the provider reported it: one line per turn in
 * usage.jsonl beside the conversations. The dashboard and
 * `grafeno-agent stats` add it up (the week's models, projects, tokens and
 * money). Providers that do not report tokens are noted as such, never
 * guessed.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { dataDir } from "./data-dir.js";
import { settingsPath } from "./settings-file.js";
import type { Usage } from "./model/types.js";

export type UsageSource = "chat" | "run" | "schedule";

export interface UsageEntry {
  readonly at: string;
  readonly provider: string;
  /** The model the provider said it used, when it said. */
  readonly model?: string;
  /** The project's folder; none: outside any project. */
  readonly project?: string;
  readonly source: UsageSource;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** US dollars, when the provider bills per token and says. */
  readonly cost?: number;
  /** False when the provider gave no token counts for the turn. */
  readonly reported: boolean;
}

/** The ledger's file; AGENT_USAGE_FILE moves it, or with "off" keeps none (the tests). */
export function usageFile(env: Record<string, string | undefined> = process.env): string {
  return env.AGENT_USAGE_FILE ?? join(dataDir(env), "usage.jsonl");
}

/** Where conversations outside any project work: no project is noted for them. */
function outsideProjects(folder: string): boolean {
  const home = resolve(join(dirname(settingsPath()), "conversations"));
  const same = (a: string, b: string) =>
    process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  return same(resolve(folder), home);
}

/** Kept this long; older lines go when the file grows. */
const KEPT_DAYS = 120;
const TRIM_AT_BYTES = 4 * 1024 * 1024;

export interface UsageNote {
  readonly provider: string;
  readonly model?: string | undefined;
  readonly project?: string | undefined;
  readonly source: UsageSource;
}

/** Notes a turn's usage. Never throws: a ledger that cannot be written does not stop a turn. */
export function recordUsage(
  note: UsageNote,
  usage: Usage,
  options: { file?: string; now?: Date } = {},
): void {
  const file = options.file ?? usageFile();
  if (file === "off") return;
  const reported =
    usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens > 0 ||
    usage.costUsd !== undefined;
  const entry: UsageEntry = {
    at: (options.now ?? new Date()).toISOString(),
    provider: note.provider,
    ...(note.model ? { model: note.model } : {}),
    ...(note.project && !outsideProjects(note.project) ? { project: note.project } : {}),
    source: note.source,
    input: usage.inputTokens,
    output: usage.outputTokens,
    cacheRead: usage.cacheReadTokens,
    cacheWrite: usage.cacheWriteTokens,
    ...(usage.costUsd === undefined ? {} : { cost: usage.costUsd }),
    reported,
  };
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8");
    if (statSync(file).size > TRIM_AT_BYTES) trim(file, options.now ?? new Date());
  } catch {
    // Not kept this time.
  }
}

function trim(file: string, now: Date): void {
  const since = now.getTime() - KEPT_DAYS * 24 * 3600_000;
  const kept = readUsage({ file }).filter((e) => Date.parse(e.at) >= since);
  writeFileSync(file, kept.map((e) => `${JSON.stringify(e)}\n`).join(""), "utf8");
}

export function readUsage(options: { file?: string; since?: Date } = {}): UsageEntry[] {
  const file = options.file ?? usageFile();
  if (file === "off" || !existsSync(file)) return [];
  const since = options.since?.getTime() ?? 0;
  const out: UsageEntry[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as UsageEntry;
      if (typeof entry.at === "string" && Date.parse(entry.at) >= since) out.push(entry);
    } catch {
      // A line cut short (the computer stopped mid-write) is skipped.
    }
  }
  return out;
}

export interface UsageTotals {
  readonly turns: number;
  /** Turns whose provider gave no token counts. */
  readonly unreported: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** Money reported by pay-per-token providers, in US dollars. */
  readonly cost: number;
}

export interface UsageRow extends UsageTotals {
  readonly key: string;
}

export interface UsageSummary {
  readonly since: string;
  readonly days: number;
  readonly total: UsageTotals;
  readonly byProvider: readonly UsageRow[];
  /** Keyed "provider · model". */
  readonly byModel: readonly UsageRow[];
  /** Keyed by the project's folder; "" for outside any project. */
  readonly byProject: readonly UsageRow[];
  readonly bySource: readonly UsageRow[];
  /** Day by day (local dates, oldest first): tokens and turns. */
  readonly byDay: readonly UsageRow[];
}

const EMPTY: UsageTotals = {
  turns: 0,
  unreported: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
};

function plus(a: UsageTotals, e: UsageEntry): UsageTotals {
  return {
    turns: a.turns + 1,
    unreported: a.unreported + (e.reported ? 0 : 1),
    input: a.input + e.input,
    output: a.output + e.output,
    cacheRead: a.cacheRead + e.cacheRead,
    cacheWrite: a.cacheWrite + e.cacheWrite,
    cost: a.cost + (e.cost ?? 0),
  };
}

/** Tokens a row counts: what went in (cache reads included) and what came out. */
export function tokensOf(t: UsageTotals): number {
  return t.input + t.output + t.cacheRead + t.cacheWrite;
}

function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The last `days` days added up, the busiest first in each list. */
export function summarizeUsage(
  entries: readonly UsageEntry[],
  options: { days?: number; now?: Date } = {},
): UsageSummary {
  const days = options.days ?? 7;
  const now = options.now ?? new Date();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  const groups = {
    provider: new Map<string, UsageTotals>(),
    model: new Map<string, UsageTotals>(),
    project: new Map<string, UsageTotals>(),
    source: new Map<string, UsageTotals>(),
    day: new Map<string, UsageTotals>(),
  };
  for (let i = 0; i < days; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    groups.day.set(localDay(d), EMPTY);
  }
  let total = EMPTY;
  for (const e of entries) {
    const at = new Date(e.at);
    if (at < start || at > now) continue;
    total = plus(total, e);
    const add = (map: Map<string, UsageTotals>, key: string) => {
      map.set(key, plus(map.get(key) ?? EMPTY, e));
    };
    add(groups.provider, e.provider);
    add(groups.model, `${e.provider} · ${e.model ?? "default"}`);
    add(groups.project, e.project ?? "");
    add(groups.source, e.source);
    add(groups.day, localDay(at));
  }
  // Busiest first: by tokens where they were reported, then by turns.
  const ranked = (map: Map<string, UsageTotals>) =>
    [...map.entries()]
      .map(([key, t]) => ({ key, ...t }))
      .sort((a, b) => tokensOf(b) - tokensOf(a) || b.turns - a.turns || a.key.localeCompare(b.key));
  return {
    since: start.toISOString(),
    days,
    total,
    byProvider: ranked(groups.provider),
    byModel: ranked(groups.model),
    byProject: ranked(groups.project),
    bySource: ranked(groups.source),
    byDay: [...groups.day.entries()].map(([key, t]) => ({ key, ...t })),
  };
}

/** A project's name for a folder: its last part. */
export function projectLabel(folder: string): string {
  return folder === "" ? "No project" : basename(folder) || folder;
}
