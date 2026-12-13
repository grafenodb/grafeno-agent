/**
 * Commands in a real terminal (a pseudo-terminal, PTY), for when someone
 * watches them: programs that ask only when they see a terminal (bash's
 * `read -p`, installers, prompts with colors) behave as in a console, and
 * the person answers them from the page. `node-pty` is optional: without
 * it (no build for this system), commands keep plain pipes.
 */
import { createRequire } from "node:module";

/** The part of node-pty used here. */
export interface PtyProcess {
  readonly pid: number;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  kill(signal?: string): void;
}

export interface PtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: Record<string, string | undefined>;
    },
  ): PtyProcess;
}

let loaded: PtyModule | null | undefined;

/**
 * node-pty, when it is installed and works here; `undefined` when not, or
 * when AGENT_PTY=off says to keep plain pipes.
 */
export function ptyModule(
  env: Record<string, string | undefined> = process.env,
): PtyModule | undefined {
  if (env.AGENT_PTY?.trim().toLowerCase() === "off") return undefined;
  if (loaded === undefined) {
    try {
      loaded = createRequire(import.meta.url)("node-pty") as PtyModule;
    } catch {
      loaded = null;
    }
  }
  return loaded ?? undefined;
}

/* eslint-disable no-control-regex -- a terminal's escapes are control characters. */
/** Escape sequences a terminal reads (colors, cursor moves, titles), complete ones. */
const ESCAPES =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]|\u001b[()][0-9A-Za-z]/g;
/** The start of a sequence cut at the end of a chunk. */
const CUT = /\u001b(?:\[[0-?]*[ -/]*|\][^\u0007\u001b]*|\u001b?|[()])?$/;
/* eslint-enable no-control-regex */

/**
 * Takes a terminal's output a chunk at a time and gives it back without its
 * escape sequences, keeping a sequence cut between two chunks until it is
 * whole. Carriage returns stay: `screenText` resolves them.
 */
export function escapeStripper(): (chunk: string) => string {
  let held = "";
  return (chunk) => {
    const text = held + chunk;
    const cut = CUT.exec(text);
    held = cut ? cut[0] : "";
    return (cut ? text.slice(0, cut.index) : text).replace(ESCAPES, "");
  };
}

/**
 * Text as a terminal would show it: escapes gone, and on each line what a
 * carriage return wrote over (a progress bar) replaced by what came after.
 */
export function screenText(text: string): string {
  return text
    .replace(ESCAPES, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const at = line.lastIndexOf("\r", line.length - 2);
      return (at < 0 ? line : line.slice(at + 1)).replace(/\r$/, "");
    })
    .join("\n");
}

/** What ends a terminal's input: Ctrl+D on Unix, Ctrl+Z then Enter on Windows. */
export const END_OF_INPUT = process.platform === "win32" ? "\u001a\r" : "\u0004";
