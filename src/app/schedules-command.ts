/**
 * `grafeno-agent schedules`: the scheduled tasks from the command line, and
 * what the system's scheduler runs (`run-due`).
 */
import { appendFileSync } from "node:fs";
import { isDue, nextOf, ScheduleStore } from "../schedules.js";
import type { SystemScheduler } from "./schedule-system.js";

export interface SchedulesCommandOptions {
  readonly say: (line: string) => void;
  readonly store?: ScheduleStore;
  readonly system: () => SystemScheduler;
  /** Runs the tasks that are due (the web API's runner, without its server). */
  readonly runDue: () => Promise<void>;
  /** Runs one task now; says how it went (or that it started, elsewhere). */
  readonly runOne?: (id: string) => Promise<string>;
  /** The folder a new task works in with --here. */
  readonly cwd?: string;
}

const USAGE = `grafeno-agent schedules                 the scheduled tasks
grafeno-agent schedules add --name N --when "0 9 * * 1-5" --prompt "..." [--here | --project PATH]
                        [--provider ID] [--changes]   a new task (--changes: it may change files)
grafeno-agent schedules on|off|run|delete <name or id>
grafeno-agent schedules run-due         run those whose time came (what the system runs)
grafeno-agent schedules install [--every N]  Task Scheduler runs them every N minutes (default 5)
grafeno-agent schedules uninstall       Task Scheduler stops running them
grafeno-agent schedules status          whether the system runs them`;

export async function schedulesCommand(
  argv: readonly string[],
  options: SchedulesCommandOptions,
): Promise<number> {
  const store = options.store ?? new ScheduleStore();
  const { say } = options;
  const [sub = "list"] = argv;
  switch (sub) {
    case "add": {
      const flag = (name: string) => {
        const at = argv.indexOf(name);
        return at < 0 ? undefined : argv[at + 1];
      };
      try {
        const made = store.add({
          name: flag("--name"),
          prompt: flag("--prompt"),
          when: flag("--when"),
          project: argv.includes("--here")
            ? (options.cwd ?? process.cwd())
            : (flag("--project") ?? null),
          ...(flag("--provider") ? { provider: flag("--provider") } : {}),
          changes: argv.includes("--changes"),
        });
        say(`Added "${made.name}": next ${nextOf(made)?.toLocaleString() ?? "never"}.`);
        return 0;
      } catch (error) {
        say(error instanceof Error ? error.message : String(error));
        say(USAGE);
        return 2;
      }
    }
    case "on":
    case "off":
    case "run":
    case "delete": {
      const wanted = argv.slice(1).join(" ").trim().toLowerCase();
      const found = store.list().find((s) => s.id === wanted || s.name.toLowerCase() === wanted);
      if (!found) {
        say(wanted ? `No scheduled task called "${wanted}".` : USAGE);
        return 1;
      }
      if (sub === "delete") {
        store.remove(found.id);
        say(`Deleted "${found.name}".`);
      } else if (sub === "run") {
        if (!options.runOne) {
          say("Run it from the terminal: grafeno-agent schedules run <name>.");
          return 1;
        }
        say(await options.runOne(found.id));
      } else {
        const changed = store.update(found.id, { enabled: sub === "on" });
        say(
          changed.enabled
            ? `"${found.name}" is on: next ${nextOf(changed)?.toLocaleString() ?? "never"}.`
            : `"${found.name}" is off.`,
        );
      }
      return 0;
    }
    case "list": {
      const list = store.list();
      if (list.length === 0) {
        say(
          "No scheduled tasks. Add one: grafeno-agent schedules add, or the web's Scheduled page.",
        );
      }
      for (const s of list) {
        const next = s.enabled ? (nextOf(s)?.toLocaleString() ?? "never") : "off";
        const last = s.last ? ` · last ${s.last.ok ? "done" : "failed"} ${s.last.at}` : "";
        say(`${s.name}  [${s.when}]  next: ${next}${last}`);
      }
      return 0;
    }
    case "run-due": {
      const before = new Map(store.list().map((s) => [s.id, s.lastRun]));
      const due = store.list().filter((s) => isDue(s, new Date()));
      if (due.length > 0) await options.runDue();
      const ran = store.list().filter((s) => s.lastRun !== before.get(s.id));
      // A line per run that did something, beside the list: what ran, and how.
      if (ran.length > 0) {
        const line = ran
          .map(
            (s) =>
              `${s.name}: ${s.last ? (s.last.ok ? "done" : `failed (${s.last.text})`) : "started"}`,
          )
          .join("; ");
        try {
          appendFileSync(
            store.file.replace(/\.json$/, ".log"),
            `${new Date().toISOString()} ${line}\n`,
          );
        } catch {
          // A log that cannot be written does not stop the tasks.
        }
        say(line);
      }
      return 0;
    }
    case "install": {
      const at = argv.indexOf("--every");
      const every = at < 0 ? 5 : Number(argv[at + 1]);
      try {
        say((await options.system().install(every)).detail);
        return 0;
      } catch (error) {
        say(error instanceof Error ? error.message : String(error));
        return 1;
      }
    }
    case "uninstall":
      try {
        say((await options.system().uninstall()).detail);
        return 0;
      } catch (error) {
        say(error instanceof Error ? error.message : String(error));
        return 1;
      }
    case "status":
      say((await options.system().status()).detail);
      return 0;
    default:
      say(USAGE);
      return 2;
  }
}
