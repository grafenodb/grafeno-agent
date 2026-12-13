/**
 * `grafeno-agent stats`: what the agent spent, as the dashboard shows it —
 * the busiest models and projects, tokens as the providers reported them,
 * and the money pay-per-token providers said.
 */
import { loadProjects } from "../projects.js";
import {
  projectLabel,
  readUsage,
  summarizeUsage,
  tokensOf,
  type UsageEntry,
  type UsageRow,
} from "../usage-ledger.js";

export interface StatsOptions {
  readonly say: (line: string) => void;
  readonly entries?: (since: Date) => readonly UsageEntry[];
  /** A project's name for its folder. */
  readonly projectName?: (folder: string) => string | undefined;
  readonly now?: Date;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function formatCost(usd: number): string {
  return usd >= 1 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(4)}`;
}

function line(row: UsageRow, label: string): string {
  const tokens = tokensOf(row);
  const parts = [
    `${String(row.turns)} turn${row.turns === 1 ? "" : "s"}`,
    tokens > 0 ? `${formatTokens(tokens)} tokens` : undefined,
    row.unreported > 0 ? `${String(row.unreported)} without token counts` : undefined,
    row.cost > 0 ? formatCost(row.cost) : undefined,
  ].filter(Boolean);
  return `  ${label.padEnd(34)} ${parts.join(" · ")}`;
}

export function statsCommand(argv: readonly string[], options: StatsOptions): number {
  const at = argv.indexOf("--days");
  const days = at < 0 ? 7 : Number(argv[at + 1]);
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    options.say("Usage: grafeno-agent stats [--days N]   (N from 1 to 90; default 7)");
    return 2;
  }
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - (days + 1) * 24 * 3600_000);
  const entries = (options.entries ?? ((s: Date) => readUsage({ since: s })))(since);
  const summary = summarizeUsage(entries, { days, now });
  const { say } = options;
  const t = summary.total;
  say(`The last ${String(days)} day${days === 1 ? "" : "s"}:`);
  if (t.turns === 0) {
    say("  Nothing yet: turns are counted from now on, as each provider reports them.");
    return 0;
  }
  say(
    `  ${String(t.turns)} turns · ${formatTokens(t.input + t.cacheRead + t.cacheWrite)} in, ${formatTokens(t.output)} out` +
      (t.cacheRead > 0 ? ` (${formatTokens(t.cacheRead)} read from cache)` : "") +
      (t.cost > 0 ? ` · ${formatCost(t.cost)} billed per token` : ""),
  );
  if (t.unreported > 0) {
    say(`  ${String(t.unreported)} turns came from providers that do not report tokens.`);
  }
  const name = options.projectName ?? defaultProjectName();
  say("Models:");
  for (const row of summary.byModel.slice(0, 8)) say(line(row, row.key));
  say("Projects:");
  for (const row of summary.byProject.slice(0, 8)) {
    say(line(row, row.key === "" ? "No project" : (name(row.key) ?? projectLabel(row.key))));
  }
  say("Where:");
  for (const row of summary.bySource) say(line(row, row.key));
  return 0;
}

function defaultProjectName(): (folder: string) => string | undefined {
  let names: Map<string, string> | undefined;
  return (folder) => {
    names ??= new Map(loadProjects().map((p) => [p.path, p.name]));
    return names.get(folder);
  };
}
