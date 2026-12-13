/**
 * Scheduled tasks: something for the agent to do on its own at set times
 * (a cron expression), in a project or outside any. They are kept beside
 * the settings and run by the web server while it is up; a run missed
 * while it was down runs once when it comes back.
 */
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { settingsPath } from "./settings-file.js";

export interface ScheduleResult {
  readonly at: string;
  readonly ok: boolean;
  /** The answer's start, or why it failed. */
  readonly text: string;
  /** The conversation it was done in, to open it. */
  readonly conversation?: string;
}

export interface Schedule {
  readonly id: string;
  readonly name: string;
  /** What to ask the agent. */
  readonly prompt: string;
  /** When: five cron fields (minute hour day month weekday) or @hourly, @daily, @weekly. */
  readonly when: string;
  /** The project's folder; null: outside any project. */
  readonly project: string | null;
  /** The agent that does it; none: the one chosen for chats. */
  readonly provider?: string;
  /**
   * Whether it may change files and run commands without asking (nobody is
   * there to say yes). Without it, what would be asked is refused.
   */
  readonly changes: boolean;
  readonly enabled: boolean;
  readonly created: string;
  readonly lastRun?: string;
  readonly last?: ScheduleResult;
}

export function schedulesFile(env: Record<string, string | undefined> = process.env): string {
  return join(dirname(settingsPath(env)), "schedules.json");
}

// ---- cron -------------------------------------------------------------------

/** A cron expression read: the values each field allows. */
export interface Cron {
  readonly minute: ReadonlySet<number>;
  readonly hour: ReadonlySet<number>;
  readonly day: ReadonlySet<number>;
  readonly month: ReadonlySet<number>;
  readonly weekday: ReadonlySet<number>;
  /** Day and weekday both restricted: either matches (as cron does). */
  readonly either: boolean;
}

const ALIASES: Readonly<Record<string, string>> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
};

const FIELDS = [
  ["minute", 0, 59],
  ["hour", 0, 23],
  ["day", 1, 31],
  ["month", 1, 12],
  ["weekday", 0, 7],
] as const;

/** Reads a cron expression, or says what is wrong with it. */
export function parseCron(expression: string): Cron | string {
  const text = ALIASES[expression.trim().toLowerCase()] ?? expression.trim();
  const parts = text.split(/\s+/);
  if (parts.length !== 5) {
    return "Give five fields (minute hour day month weekday), such as 0 9 * * 1-5, or @hourly, @daily, @weekly.";
  }
  const sets: Set<number>[] = [];
  for (const [i, [name, min, max]] of FIELDS.entries()) {
    const set = new Set<number>();
    for (const item of (parts[i] ?? "").split(",")) {
      const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(item);
      if (!match) return `The ${name} field "${parts[i] ?? ""}" is not understood.`;
      const step = match[4] === undefined ? 1 : Number(match[4]);
      const from = match[1] === "*" ? min : Number(match[2]);
      const to =
        match[1] === "*"
          ? max
          : match[3] === undefined
            ? match[4]
              ? max
              : from
            : Number(match[3]);
      if (step < 1 || from < min || to > max || from > to) {
        return `The ${name} field "${parts[i] ?? ""}" is out of range (${String(min)}-${String(max)}).`;
      }
      for (let v = from; v <= to; v += step) set.add(name === "weekday" && v === 7 ? 0 : v);
    }
    sets.push(set);
  }
  const [minute, hour, day, month, weekday] = sets as [
    Set<number>,
    Set<number>,
    Set<number>,
    Set<number>,
    Set<number>,
  ];
  return {
    minute,
    hour,
    day,
    month,
    weekday,
    either: parts[2] !== "*" && parts[4] !== "*",
  };
}

function dayMatches(cron: Cron, at: Date): boolean {
  const day = cron.day.has(at.getDate());
  const weekday = cron.weekday.has(at.getDay());
  if (cron.either) return day || weekday;
  return day && weekday;
}

/** The first time after `after` (local time, to the minute) the expression names. */
export function nextRun(cron: Cron, after: Date): Date | undefined {
  const at = new Date(after.getTime());
  at.setSeconds(0, 0);
  at.setMinutes(at.getMinutes() + 1);
  // Up to five years ahead (29 February on a Monday, say).
  const limit = after.getTime() + 5 * 366 * 24 * 3600 * 1000;
  while (at.getTime() <= limit) {
    if (!cron.month.has(at.getMonth() + 1)) {
      at.setMonth(at.getMonth() + 1, 1);
      at.setHours(0, 0);
      continue;
    }
    if (!dayMatches(cron, at)) {
      at.setDate(at.getDate() + 1);
      at.setHours(0, 0);
      continue;
    }
    if (!cron.hour.has(at.getHours())) {
      at.setHours(at.getHours() + 1, 0);
      continue;
    }
    if (!cron.minute.has(at.getMinutes())) {
      at.setMinutes(at.getMinutes() + 1);
      continue;
    }
    return at;
  }
  return undefined;
}

/** When a schedule runs next: after its last run (or when it was made). */
export function nextOf(schedule: Schedule): Date | undefined {
  const cron = parseCron(schedule.when);
  if (typeof cron === "string") return undefined;
  return nextRun(cron, new Date(schedule.lastRun ?? schedule.created));
}

/** Whether it should run now: on, and its time come (a missed one too, once). */
export function isDue(schedule: Schedule, now: Date): boolean {
  if (!schedule.enabled) return false;
  const next = nextOf(schedule);
  return next !== undefined && next.getTime() <= now.getTime();
}

// ---- the list ---------------------------------------------------------------

/** What a new task or a change says, checked. */
export interface ScheduleInput {
  readonly name?: unknown;
  readonly prompt?: unknown;
  readonly when?: unknown;
  readonly project?: unknown;
  readonly provider?: unknown;
  readonly changes?: unknown;
  readonly enabled?: unknown;
}

/** The scheduled tasks, kept in a file (written whole, through a temporary one). */
export class ScheduleStore {
  constructor(readonly file = schedulesFile()) {}

  list(): Schedule[] {
    if (!existsSync(this.file)) return [];
    try {
      const read = JSON.parse(readFileSync(this.file, "utf8")) as { schedules?: unknown };
      return Array.isArray(read.schedules) ? (read.schedules as Schedule[]) : [];
    } catch {
      return [];
    }
  }

  #save(list: readonly Schedule[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${String(process.pid)}.tmp`;
    writeFileSync(temporary, JSON.stringify({ schedules: list }, null, 2), "utf8");
    renameSync(temporary, this.file);
  }

  get(id: string): Schedule | undefined {
    return this.list().find((s) => s.id === id);
  }

  /** Adds a task; throws with what is wrong in it. */
  add(input: ScheduleInput, now = new Date()): Schedule {
    const checked = check(input, true);
    const schedule: Schedule = {
      id: randomUUID(),
      name: checked.name ?? "",
      prompt: checked.prompt ?? "",
      when: checked.when ?? "",
      project: checked.project ?? null,
      ...(checked.provider ? { provider: checked.provider } : {}),
      changes: checked.changes ?? false,
      enabled: checked.enabled ?? true,
      created: now.toISOString(),
    };
    this.#save([...this.list(), schedule]);
    return schedule;
  }

  /** Changes a task's settings; throws with what is wrong. */
  update(id: string, input: ScheduleInput): Schedule {
    const list = this.list();
    const found = list.find((s) => s.id === id);
    if (!found) throw new Error("No such scheduled task.");
    const checked = check(input, false);
    const changed: Schedule = {
      ...found,
      ...(checked.name === undefined ? {} : { name: checked.name }),
      ...(checked.prompt === undefined ? {} : { prompt: checked.prompt }),
      ...(checked.when === undefined ? {} : { when: checked.when }),
      ...(checked.project === undefined ? {} : { project: checked.project }),
      ...(checked.changes === undefined ? {} : { changes: checked.changes }),
      ...(checked.enabled === undefined ? {} : { enabled: checked.enabled }),
    };
    const without: Schedule = { ...changed };
    delete (without as { provider?: string }).provider;
    const withProvider: Schedule =
      checked.provider === undefined
        ? changed
        : checked.provider === ""
          ? without
          : { ...changed, provider: checked.provider };
    // A task switched back on counts from now: it does not catch up on what it skipped.
    const restarted =
      checked.enabled === true && !found.enabled
        ? { ...withProvider, lastRun: new Date().toISOString() }
        : withProvider;
    this.#save(list.map((s) => (s.id === id ? restarted : s)));
    return restarted;
  }

  /** Notes a run: when it started (so it is not run twice), then how it went. */
  ran(id: string, at: Date, result?: ScheduleResult): void {
    const list = this.list();
    this.#save(
      list.map((s) =>
        s.id === id ? { ...s, lastRun: at.toISOString(), ...(result ? { last: result } : {}) } : s,
      ),
    );
  }

  /**
   * Takes the right to run tasks, so the web server and the system's
   * scheduler never run them at once: how to give it back, or nothing when
   * another process holds it (one that died does not keep it).
   */
  lock(): (() => void) | undefined {
    const path = `${this.file}.lock`;
    mkdirSync(dirname(path), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(path, "wx");
        writeFileSync(fd, String(process.pid));
        closeSync(fd);
        return () => {
          try {
            unlinkSync(path);
          } catch {
            // Gone already.
          }
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const holder = Number(readFileSync(path, "utf8").trim());
        if (Number.isInteger(holder) && holder > 0 && alive(holder)) return undefined;
        try {
          unlinkSync(path);
        } catch {
          // Another took it meanwhile: the next try says.
        }
      }
    }
    return undefined;
  }

  remove(id: string): boolean {
    const list = this.list();
    const rest = list.filter((s) => s.id !== id);
    if (rest.length === list.length) return false;
    this.#save(rest);
    return true;
  }
}

function check(
  input: ScheduleInput,
  whole: boolean,
): {
  name?: string;
  prompt?: string;
  when?: string;
  project?: string | null;
  provider?: string;
  changes?: boolean;
  enabled?: boolean;
} {
  const text = (value: unknown, what: string, max: number): string | undefined => {
    if (value === undefined && !whole) return undefined;
    if (typeof value !== "string" || value.trim() === "") throw new Error(`Give its ${what}.`);
    if (value.length > max) throw new Error(`Its ${what} is too long.`);
    return value.trim();
  };
  const name = text(input.name, "name", 80);
  const prompt = text(input.prompt, "task (what the agent is to do)", 20_000);
  const when = text(input.when, "time (a cron expression)", 100);
  if (when !== undefined) {
    const cron = parseCron(when);
    if (typeof cron === "string") throw new Error(cron);
    if (nextRun(cron, new Date()) === undefined) throw new Error("That time never comes.");
  }
  const project =
    input.project === undefined
      ? undefined
      : input.project === null || input.project === ""
        ? null
        : typeof input.project === "string"
          ? input.project
          : undefined;
  if (input.project !== undefined && project === undefined) throw new Error("Choose a project.");
  if (input.provider !== undefined && typeof input.provider !== "string")
    throw new Error("Choose an agent.");
  for (const flag of ["changes", "enabled"] as const) {
    if (input[flag] !== undefined && typeof input[flag] !== "boolean")
      throw new Error(`"${flag}" is true or false.`);
  }
  return {
    ...(name === undefined ? {} : { name }),
    ...(prompt === undefined ? {} : { prompt }),
    ...(when === undefined ? {} : { when }),
    ...(project === undefined ? {} : { project }),
    ...(typeof input.provider === "string" ? { provider: input.provider.trim() } : {}),
    ...(typeof input.changes === "boolean" ? { changes: input.changes } : {}),
    ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
  };
}

/** Whether a process is still there. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
