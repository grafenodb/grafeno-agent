import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Where the agent's settings file is: `GRAFENO_AGENT_CONFIG` when set, else
 * `%APPDATA%\grafeno-agent\config.env` on Windows and
 * `$XDG_CONFIG_HOME/grafeno-agent/config.env` (or `~/.config/...`) elsewhere.
 */
export function settingsPath(env: Record<string, string | undefined> = process.env): string {
  if (env.GRAFENO_AGENT_CONFIG) return env.GRAFENO_AGENT_CONFIG;
  if (process.platform === "win32" && env.APPDATA) {
    return join(env.APPDATA, "grafeno-agent", "config.env");
  }
  const base = env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(base, "grafeno-agent", "config.env");
}

export interface LoadedSettings {
  /** The files read, in order (earlier ones win; real environment variables win over all). */
  readonly files: readonly string[];
}

/**
 * Loads the settings into the environment, without overriding variables
 * already set. From an installed package, only the settings file is read:
 * never the `.env` of the folder it runs in, which belongs to the user's
 * project. Run from the source (development), `./.env` is read first.
 */
export function loadSettings(options: { fromSource: boolean }): LoadedSettings {
  const files: string[] = [];
  if (options.fromSource && existsSync(".env")) {
    process.loadEnvFile(".env");
    files.push(".env");
  }
  const path = settingsPath();
  if (existsSync(path)) {
    process.loadEnvFile(path);
    files.push(path);
  }
  return { files };
}

/** The settings file a new user starts from. */
export function settingsTemplate(): string {
  const example = new URL("../.env.example", import.meta.url);
  if (existsSync(example)) return readFileSync(example, "utf8");
  return "GRAFENO_URL=http://127.0.0.1:7810\nGRAFENO_AGENT_KEY=\nGRAFENO_NAMESPACE=grafeno-agent\n";
}

/**
 * Sets these variables in the settings file, keeping every other line (and
 * the comments) as it was; a variable not there yet is added at the end. The
 * file is made from the template when missing, readable by its owner only.
 */
export function updateSettings(
  values: Readonly<Record<string, string>>,
  path = settingsPath(),
): void {
  // One setting per line: a name or value that could start another line, or
  // hide one, is refused, so no value can set a different setting.
  for (const [name, value] of Object.entries(values)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Not a setting's name: ${name}`);
    if (/[\r\n\0\u2028\u2029]/.test(value)) {
      throw new Error(`The value of ${name} cannot hold a line break.`);
    }
  }
  const text = existsSync(path) ? readFileSync(path, "utf8") : settingsTemplate();
  const pending = new Map(Object.entries(values));
  const lines = text.split(/\r?\n/).map((line) => {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    const name = match?.[1];
    if (name === undefined || !pending.has(name)) return line;
    const value = pending.get(name) ?? "";
    pending.delete(name);
    return `${name}=${value}`;
  });
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const [name, value] of pending) lines.push(`${name}=${value}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
}

/**
 * Writes the settings file from the template, readable by its owner only.
 * Returns false when one is already there (it is never overwritten).
 */
export function initSettings(path = settingsPath()): boolean {
  if (existsSync(path)) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, settingsTemplate(), { mode: 0o600 });
  return true;
}
