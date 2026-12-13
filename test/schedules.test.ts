import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cronAdvice, TASK_NAME, windowsScheduler } from "../src/app/schedule-system.js";
import { schedulesCommand } from "../src/app/schedules-command.js";
import { isDue, nextOf, nextRun, parseCron, ScheduleStore } from "../src/schedules.js";

const at = (text: string) => new Date(text);
const next = (expression: string, after: string) => {
  const cron = parseCron(expression);
  if (typeof cron === "string") throw new Error(cron);
  return nextRun(cron, at(after));
};

describe("cron expressions", () => {
  it("reads lists, ranges, steps and the aliases", () => {
    const cron = parseCron("*/15 9-17 * * 1-5");
    if (typeof cron === "string") throw new Error(cron);
    expect([...cron.minute]).toEqual([0, 15, 30, 45]);
    expect(cron.hour.size).toBe(9);
    expect([...cron.weekday]).toEqual([1, 2, 3, 4, 5]);
    expect(typeof parseCron("@daily")).toBe("object");
    // Sunday is 0 or 7.
    const sunday = parseCron("0 0 * * 7");
    expect(typeof sunday === "object" && sunday.weekday.has(0)).toBe(true);
  });

  it("says what is wrong", () => {
    expect(parseCron("* * *")).toMatch(/five fields/);
    expect(parseCron("61 * * * *")).toMatch(/minute field "61" is out of range/);
    expect(parseCron("a * * * *")).toMatch(/not understood/);
  });

  it("finds the next time, in local time", () => {
    expect(next("0 9 * * *", "2026-12-13T08:30:00")).toEqual(at("2026-12-13T09:00:00"));
    expect(next("0 9 * * *", "2026-12-13T09:00:00")).toEqual(at("2026-12-14T09:00:00"));
    // 13 December 2026 is a Sunday: Monday to Friday starts on the 14th.
    expect(next("30 8 * * 1-5", "2026-12-12T10:00:00")).toEqual(at("2026-12-14T08:30:00"));
    expect(next("0 0 29 2 *", "2026-03-01T00:00:00")).toEqual(at("2028-02-29T00:00:00"));
    // Day and weekday both given: either one.
    expect(next("0 12 1 * 3", "2026-12-13T00:00:00")).toEqual(at("2026-12-16T12:00:00"));
  });
});

describe("the scheduled tasks", () => {
  let dir: string;
  let store: ScheduleStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ga-schedules-"));
    store = new ScheduleStore(join(dir, "schedules.json"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps tasks, checks them, and knows when each is due (a missed one once)", () => {
    expect(() => store.add({ name: "x", prompt: "p", when: "nope" })).toThrow(/five fields/);
    expect(() => store.add({ name: "", prompt: "p", when: "@daily" })).toThrow(/name/);
    const made = store.add(
      { name: "Morning", prompt: "Run the tests", when: "0 9 * * *", project: null },
      at("2026-12-13T08:00:00"),
    );
    expect(made).toMatchObject({ enabled: true, changes: false, project: null });
    expect(nextOf(made)).toEqual(at("2026-12-13T09:00:00"));
    expect(isDue(made, at("2026-12-13T08:59:00"))).toBe(false);
    // The server was off for two days: due, once.
    expect(isDue(made, at("2026-12-15T12:00:00"))).toBe(true);
    store.ran(made.id, at("2026-12-15T12:00:00"), {
      at: "2026-12-15T12:01:00.000Z",
      ok: true,
      text: "All pass.",
    });
    const after = store.get(made.id);
    expect(after?.last?.text).toBe("All pass.");
    expect(after && isDue(after, at("2026-12-15T12:30:00"))).toBe(false);
    expect(after && nextOf(after)).toEqual(at("2026-12-16T09:00:00"));
  });

  it("is switched off and on, and back on it does not catch up", () => {
    const made = store.add({ name: "n", prompt: "p", when: "@hourly" }, at("2020-01-01T00:00:00"));
    const off = store.update(made.id, { enabled: false });
    expect(isDue(off, new Date())).toBe(false);
    const on = store.update(made.id, { enabled: true, provider: "codex" });
    expect(on.provider).toBe("codex");
    expect(isDue(on, new Date())).toBe(false);
    expect(store.update(made.id, { provider: "" }).provider).toBeUndefined();
    expect(() => store.update(made.id, { changes: "yes" })).toThrow(/true or false/);
    expect(store.remove(made.id)).toBe(true);
    expect(store.list()).toEqual([]);
  });
});

describe("one runner at a time", () => {
  it("lets one process take the lock, and takes it back from one that died", () => {
    const dir = mkdtempSync(join(tmpdir(), "ga-lock-"));
    try {
      const store = new ScheduleStore(join(dir, "schedules.json"));
      const release = store.lock();
      expect(release).toBeTypeOf("function");
      expect(store.lock()).toBeUndefined();
      release?.();
      // A lock left by a process that is gone.
      writeFileSync(join(dir, "schedules.json.lock"), "999999999");
      const again = store.lock();
      expect(again).toBeTypeOf("function");
      again?.();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Task Scheduler", () => {
  it("is set with schtasks, hidden, and says how often it runs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ga-sys-"));
    try {
      const calls: string[][] = [];
      let installed = false;
      const scheduler = windowsScheduler({
        launcher: join(dir, "run.vbs"),
        command: ["C:\\node.exe", "C:\\agent\\cli.js", "schedules", "run-due"],
        runner: (file, args) => {
          calls.push([file, ...args]);
          if (args[0] === "/Create") installed = true;
          if (args[0] === "/Delete") installed = false;
          if (args[0] === "/Query") {
            return Promise.resolve(
              installed
                ? { code: 0, out: "<Repetition><Interval>PT5M</Interval></Repetition>" }
                : { code: 1, out: "ERROR: not found" },
            );
          }
          return Promise.resolve({ code: 0, out: "SUCCESS" });
        },
      });
      expect((await scheduler.status()).installed).toBe(false);
      const on = await scheduler.install(5);
      expect(on).toMatchObject({ installed: true, every: 5 });
      expect(calls.find((c) => c[1] === "/Create")).toEqual(
        expect.arrayContaining(["/TN", TASK_NAME, "/SC", "MINUTE", "/MO", "5"]),
      );
      const vbs = readFileSync(join(dir, "run.vbs"), "utf8");
      expect(vbs).toContain('""C:\\node.exe"" ""C:\\agent\\cli.js"" ""schedules"" ""run-due""');
      expect(vbs).toContain(", 0, False");
      await expect(scheduler.install(0)).rejects.toThrow(/1 to 60/);
      expect((await scheduler.uninstall()).installed).toBe(false);
      expect(existsSync(join(dir, "run.vbs"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs from the command line what is due, and says what it did", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ga-cmd-"));
    try {
      const store = new ScheduleStore(join(dir, "schedules.json"));
      const made = store.add(
        { name: "Due", prompt: "p", when: "@hourly" },
        at("2020-01-01T00:00:00"),
      );
      const said: string[] = [];
      const options = {
        say: (line: string) => said.push(line),
        store,
        system: cronAdvice,
        runDue: () => {
          store.ran(made.id, new Date(), { at: new Date().toISOString(), ok: true, text: "ok" });
          return Promise.resolve();
        },
      };
      expect(await schedulesCommand(["run-due"], options)).toBe(0);
      expect(said.at(-1)).toBe("Due: done");
      // Noted beside its own list, nowhere else.
      expect(readFileSync(join(dir, "schedules.log"), "utf8")).toMatch(/Due: done\n$/);
      said.length = 0;
      expect(await schedulesCommand(["run-due"], options)).toBe(0);
      expect(said).toEqual([]);
      expect(await schedulesCommand(["install"], options)).toBe(1);
      expect(said.at(-1)).toMatch(/crontab/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("scheduled tasks from the command line", () => {
  it("adds one, switches it off and on, runs it and deletes it, by name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ga-sched-cli-"));
    try {
      const store = new ScheduleStore(join(dir, "schedules.json"));
      const said: string[] = [];
      const ran: string[] = [];
      const options = {
        say: (line: string) => said.push(line),
        store,
        system: cronAdvice,
        runDue: () => Promise.resolve(),
        runOne: (id: string) => {
          ran.push(id);
          return Promise.resolve("Done: ok");
        },
        cwd: dir,
      };
      expect(
        await schedulesCommand(
          [
            "add",
            "--name",
            "Nightly tests",
            "--when",
            "0 3 * * *",
            "--prompt",
            "Run tests",
            "--here",
          ],
          options,
        ),
      ).toBe(0);
      expect(store.list()[0]).toMatchObject({
        name: "Nightly tests",
        project: dir,
        changes: false,
      });
      expect(await schedulesCommand(["off", "nightly", "tests"], options)).toBe(0);
      expect(store.list()[0]?.enabled).toBe(false);
      expect(await schedulesCommand(["on", "Nightly tests"], options)).toBe(0);
      expect(store.list()[0]?.enabled).toBe(true);
      expect(await schedulesCommand(["run", "Nightly tests"], options)).toBe(0);
      expect(ran).toHaveLength(1);
      expect(said.at(-1)).toBe("Done: ok");
      expect(await schedulesCommand(["delete", "nope"], options)).toBe(1);
      expect(await schedulesCommand(["delete", "Nightly tests"], options)).toBe(0);
      expect(store.list()).toEqual([]);
      expect(await schedulesCommand(["add", "--name", "x"], options)).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
