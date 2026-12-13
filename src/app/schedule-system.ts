/**
 * The system's own scheduler, so scheduled tasks run while the web server
 * is not: on Windows, a Task Scheduler task that runs
 * `grafeno-agent schedules run-due` every few minutes, hidden, while the
 * person is signed in (no password is stored). Elsewhere, the cron line to
 * add is said.
 */
import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { schedulesFile } from "../schedules.js";

/** The task's name in Task Scheduler (in a folder of its own). */
export const TASK_NAME = "Grafeno Agent\\Scheduled tasks";

export interface SystemStatus {
  /** This system's scheduler can be set from here. */
  readonly supported: boolean;
  readonly installed: boolean;
  /** Every how many minutes it runs, when installed. */
  readonly every?: number;
  /** A line for the person: what it is, or what to do. */
  readonly detail: string;
}

export interface SystemScheduler {
  status(): Promise<SystemStatus>;
  install(every: number): Promise<SystemStatus>;
  uninstall(): Promise<SystemStatus>;
}

/** Runs a program; resolves to its exit code and output. */
export type Runner = (
  file: string,
  args: readonly string[],
) => Promise<{ code: number; out: string }>;

const run: Runner = (file, args) =>
  new Promise((resolve) => {
    execFile(file, [...args], { windowsHide: true, timeout: 20_000 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, out: `${stdout}${stderr}` });
    });
  });

/** The command the system runs: this Node, this agent, `schedules run-due`. */
export function runDueCommand(): readonly [string, string, ...string[]] {
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
  return [process.execPath, cli, "schedules", "run-due"];
}

/** A VBScript that starts the command with no window. */
export function hiddenLauncher(command: readonly string[]): string {
  const line = command.map((part) => `""${part.replace(/"/g, "")}""`).join(" ");
  return `' Made by Grafeno Agent: runs its scheduled tasks with no window.\r\nCreateObject("WScript.Shell").Run "${line}", 0, False\r\n`;
}

/** Task Scheduler on Windows, through schtasks.exe. */
export function windowsScheduler(
  options: {
    readonly runner?: Runner;
    readonly launcher?: string;
    readonly command?: readonly string[];
  } = {},
): SystemScheduler {
  const runner = options.runner ?? run;
  const launcher = options.launcher ?? join(dirname(schedulesFile()), "run-scheduled.vbs");
  const status = async (): Promise<SystemStatus> => {
    const query = await runner("schtasks.exe", ["/Query", "/TN", TASK_NAME, "/XML"]);
    if (query.code !== 0) {
      return {
        supported: true,
        installed: false,
        detail: "Task Scheduler does not run them: they run only while grafeno-agent web is up.",
      };
    }
    // The repetition is in the task's XML, the same in every language.
    const minutes = /<Interval>PT(\d+)M<\/Interval>/.exec(query.out)?.[1];
    const every = minutes === undefined ? undefined : Number(minutes);
    return {
      supported: true,
      installed: true,
      ...(every === undefined ? {} : { every }),
      detail: `Task Scheduler runs the tasks that are due every ${every === undefined ? "few" : String(every)} minutes while you are signed in, also with the web server off.`,
    };
  };
  return {
    status,
    install: async (every) => {
      if (!Number.isInteger(every) || every < 1 || every > 60)
        throw new Error("Every 1 to 60 minutes.");
      mkdirSync(dirname(launcher), { recursive: true });
      writeFileSync(launcher, hiddenLauncher(options.command ?? runDueCommand()), "utf8");
      const made = await runner("schtasks.exe", [
        "/Create",
        "/F",
        "/TN",
        TASK_NAME,
        "/SC",
        "MINUTE",
        "/MO",
        String(every),
        "/TR",
        `wscript.exe "${launcher}"`,
      ]);
      if (made.code !== 0) throw new Error(`Task Scheduler refused: ${made.out.trim()}`);
      return status();
    },
    uninstall: async () => {
      const gone = await runner("schtasks.exe", ["/Delete", "/F", "/TN", TASK_NAME]);
      const now = await status();
      if (gone.code !== 0 && now.installed)
        throw new Error(`Task Scheduler refused: ${gone.out.trim()}`);
      rmSync(launcher, { force: true });
      return now;
    },
  };
}

/** Elsewhere: nothing is set from here; the cron line to add is said. */
export function cronAdvice(): SystemScheduler {
  const line = `*/5 * * * * ${runDueCommand()
    .map((part) => `'${part}'`)
    .join(" ")}`;
  const status: SystemStatus = {
    supported: false,
    installed: false,
    detail: `To run them with the web server off, add this line to your crontab (crontab -e): ${line}`,
  };
  return {
    status: () => Promise.resolve(status),
    install: () => Promise.reject(new Error(status.detail)),
    uninstall: () => Promise.resolve(status),
  };
}

/** This system's scheduler. */
export function systemScheduler(): SystemScheduler {
  return process.platform === "win32" ? windowsScheduler() : cronAdvice();
}
