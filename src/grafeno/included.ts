import { spawn, execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Grafeno } from "@grafenodb/client";

/** The Grafeno release the agent includes. */
export const INCLUDED_VERSION = "0.10.1";
/** Where the included Grafeno listens: not 7810, so that it never meets a Grafeno of the user's own. */
export const INCLUDED_PORT = 7811;
export const INCLUDED_URL = `http://127.0.0.1:${String(INCLUDED_PORT)}`;

interface Asset {
  readonly file: string;
  /** Its SHA-256, from the release: written here, so a download is checked against what was published then. */
  readonly sha256: string;
  readonly size: number;
  readonly exe: string;
}

/** The official builds of the release, by platform. There is none for macOS. */
const ASSETS: Readonly<Record<string, Asset>> = {
  "win32-x64": {
    file: "grafeno-x86_64-pc-windows-msvc.zip",
    sha256: "43bd75c06edcbe8bde0d6df303b0dfa79a5b33d43c462613ecbce5f10565c096",
    size: 15_181_652,
    exe: "grafeno.exe",
  },
  "linux-x64": {
    file: "grafeno-x86_64-unknown-linux-musl.tar.gz",
    sha256: "2dfbeed104f8ef7670cb6429fa16938ed4bccfd9f0569e6c5d4389573a62dae7",
    size: 14_025_681,
    exe: "grafeno",
  },
  "linux-arm64": {
    file: "grafeno-aarch64-unknown-linux-musl.tar.gz",
    sha256: "1151be4d8afe941b9f0b15bbcf9873687eb68c4c47f5f27f8965f84df397fae8",
    size: 12_738_816,
    exe: "grafeno",
  },
};

const RELEASE = `https://github.com/grafenodb/grafeno/releases/download/v${INCLUDED_VERSION}`;

/** The build for this computer, if there is one. */
export function includedAsset(
  platform: string = process.platform,
  arch: string = process.arch,
): Asset | undefined {
  return ASSETS[`${platform}-${arch}`];
}

/** Where the included Grafeno lives: its program, its data and its log. */
export interface IncludedPaths {
  readonly dir: string;
  readonly bin: string;
  readonly db: string;
  readonly log: string;
  readonly pid: string;
}

export function includedPaths(
  env: Record<string, string | undefined> = process.env,
): IncludedPaths {
  const base = env.GRAFENO_AGENT_DATA
    ? env.GRAFENO_AGENT_DATA
    : process.platform === "win32" && env.LOCALAPPDATA
      ? join(env.LOCALAPPDATA, "grafeno-agent")
      : join(env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "grafeno-agent");
  const dir = join(base, "grafeno");
  const exe = includedAsset()?.exe ?? "grafeno";
  return {
    dir,
    bin: join(dir, INCLUDED_VERSION, exe),
    db: join(dir, "memory.redb"),
    log: join(dir, "grafeno.log"),
    pid: join(dir, "grafeno.pid"),
  };
}

/** Whether the included Grafeno is installed here. */
export function includedInstalled(paths = includedPaths()): boolean {
  return existsSync(paths.bin);
}

/** A new owner token for the included Grafeno. */
export function newOwnerToken(): string {
  return `gfo_${randomBytes(24).toString("base64url")}`;
}

export interface InstallOptions {
  readonly paths?: IncludedPaths;
  /** Told how much is downloaded, in bytes. */
  readonly onProgress?: (done: number, total: number) => void;
  readonly fetch?: typeof fetch;
}

/**
 * Downloads the official build of Grafeno for this computer, checks it
 * against the SHA-256 written above, and unpacks it. Nothing runs from a
 * download that does not match.
 */
export async function installIncluded(options: InstallOptions = {}): Promise<string> {
  const paths = options.paths ?? includedPaths();
  if (existsSync(paths.bin)) return paths.bin;
  const asset = includedAsset();
  if (!asset) {
    throw new Error(
      `Grafeno has no build for ${process.platform}-${process.arch} to include: connect to a Grafeno server instead.`,
    );
  }
  const target = join(paths.dir, INCLUDED_VERSION);
  mkdirSync(target, { recursive: true });
  const archive = join(paths.dir, asset.file);
  const response = await (options.fetch ?? fetch)(`${RELEASE}/${asset.file}`);
  if (!response.ok || !response.body) {
    throw new Error(
      `Downloading Grafeno failed: ${String(response.status)} ${response.statusText}`,
    );
  }
  const total = Number(response.headers.get("content-length")) || asset.size;
  const hash = createHash("sha256");
  const out = createWriteStream(archive);
  let done = 0;
  try {
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      done += chunk.length;
      options.onProgress?.(done, total);
      if (!out.write(chunk))
        await new Promise<void>((resolve) =>
          out.once("drain", () => {
            resolve();
          }),
        );
    }
  } finally {
    await new Promise<void>((resolve) => out.end(resolve));
  }
  const digest = hash.digest("hex");
  if (digest !== asset.sha256) {
    rmSync(archive, { force: true });
    throw new Error(
      `The Grafeno download does not match its published checksum (got ${digest}); it was deleted.`,
    );
  }
  await unpack(archive, target);
  rmSync(archive, { force: true });
  if (!existsSync(paths.bin))
    throw new Error(`Grafeno was unpacked, but ${paths.bin} is not there.`);
  return paths.bin;
}

function unpack(archive: string, target: string): Promise<void> {
  // Windows' own tar reads zip; Git's does not.
  const tar =
    process.platform === "win32" && process.env.SystemRoot
      ? join(process.env.SystemRoot, "System32", "tar.exe")
      : "tar";
  return new Promise((resolve, reject) => {
    execFile(tar, ["-xf", archive, "-C", target], { windowsHide: true }, (error) => {
      if (error) reject(new Error(`Unpacking Grafeno failed: ${error.message}`));
      else resolve();
    });
  });
}

async function healthy(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Makes sure the included Grafeno is running, in the background, on
 * 127.0.0.1:7811; it stays running for other agents and later sessions.
 * The owner token goes in through the environment, never the command line.
 */
export async function startIncluded(ownerToken: string, paths = includedPaths()): Promise<string> {
  if (await healthy(INCLUDED_URL)) return INCLUDED_URL;
  if (!existsSync(paths.bin)) {
    throw new Error("The included Grafeno is not installed yet: /palace sets it up.");
  }
  mkdirSync(paths.dir, { recursive: true });
  const log = openSync(paths.log, "a");
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(
      paths.bin,
      ["serve", "--db", paths.db, "--addr", `127.0.0.1:${String(INCLUDED_PORT)}`],
      {
        detached: true,
        stdio: ["ignore", log, log],
        windowsHide: true,
        env: { ...process.env, GRAFENO_TOKEN: ownerToken },
      },
    );
  } catch (error) {
    throw new Error(blockedProgram(error, paths.bin), { cause: error });
  }
  child.unref();
  if (child.pid !== undefined) writeFileSync(paths.pid, String(child.pid));
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await healthy(INCLUDED_URL)) return INCLUDED_URL;
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const tail = existsSync(paths.log) ? readFileSync(paths.log, "utf8").slice(-600).trim() : "";
  throw new Error(
    `The included Grafeno did not start${tail ? `: ${tail}` : ""}. Log: ${paths.log}`,
  );
}

/**
 * Why the system would not run the included Grafeno, for the person. Seen on
 * Windows 11 with Smart App Control on: it refuses programs that are not
 * signed, as the release builds are not, and Node only says "UNKNOWN".
 */
export function blockedProgram(
  error: unknown,
  program: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? "an error";
  const base = `The system did not let the included Grafeno run (${code}): ${program}.`;
  if (platform === "win32" && code === "UNKNOWN") {
    return `${base} Windows Smart App Control (or another policy) blocks programs that are not signed, and the downloaded Grafeno is not. Install Grafeno with its own setup (grafeno-windows-x64-setup.exe, from the Grafeno releases), then use /palace to connect the agent to it.`;
  }
  return `${base} Check that it may be executed, or connect the agent to a Grafeno server with /palace.`;
}

/** The version of the Grafeno answering at a URL, or undefined when none answers. */
export async function runningVersion(url: string): Promise<string | undefined> {
  try {
    const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { version?: unknown };
    return typeof body.version === "string" ? body.version : "unknown";
  } catch {
    return undefined;
  }
}

/** Versions of the included Grafeno already unpacked here, other than this release's. */
export function olderInstalls(paths: IncludedPaths = includedPaths()): string[] {
  if (!existsSync(paths.dir)) return [];
  const exe = includedAsset()?.exe ?? "grafeno";
  return readdirSync(paths.dir).filter(
    (name) => name !== INCLUDED_VERSION && existsSync(join(paths.dir, name, exe)),
  );
}

export interface EnsureOptions {
  readonly paths?: IncludedPaths;
  /** Told what happens, in a line, for the person. */
  readonly say?: (line: string) => void;
  /** For tests: what is asked of the system. */
  readonly running?: (url: string) => Promise<string | undefined>;
  readonly install?: (paths: IncludedPaths) => Promise<string>;
  readonly start?: (ownerToken: string, paths: IncludedPaths) => Promise<string>;
  readonly stop?: (paths: IncludedPaths) => boolean;
}

/**
 * The included Grafeno running at this release's version, updating it when
 * an older one was installed before:
 *
 * - this release already answers on its port: nothing to do;
 * - an older one answers, started by this agent (its pid file): the new
 *   build is downloaded and checked first, the old one is stopped, the
 *   database is copied aside once (a newer Grafeno upgrades the file in
 *   place, and the older could not read it again), and the new one starts;
 * - another program answers on the port: it is left alone;
 * - nothing answers and only an older build is here: the new one is
 *   downloaded, the database copied aside, and it starts.
 *
 * The older builds are removed once the new one runs; the data stays.
 */
export async function ensureIncluded(
  ownerToken: string,
  options: EnsureOptions = {},
): Promise<string> {
  const paths = options.paths ?? includedPaths();
  const running = options.running ?? runningVersion;
  const install = options.install ?? ((p: IncludedPaths) => installIncluded({ paths: p }));
  const start = options.start ?? startIncluded;
  const stop = options.stop ?? stopIncluded;

  const version = await running(INCLUDED_URL);
  if (version === INCLUDED_VERSION) return INCLUDED_URL;
  const older = olderInstalls(paths);
  if (version !== undefined) {
    // Something older answers: ours only if this agent started it.
    if (!existsSync(paths.pid)) return INCLUDED_URL;
    options.say?.(`Updating the included Grafeno from ${version} to ${INCLUDED_VERSION}…`);
    await install(paths);
    stop(paths);
    const deadline = Date.now() + 15_000;
    while ((await running(INCLUDED_URL)) !== undefined && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    keepCopy(paths, version);
  } else if (!existsSync(paths.bin) && older.length > 0) {
    options.say?.(`Updating the included Grafeno from ${older.join(", ")} to ${INCLUDED_VERSION}…`);
    await install(paths);
    keepCopy(paths, older.join("+"));
  }
  const url = await start(ownerToken, paths);
  for (const name of olderInstalls(paths)) {
    rmSync(join(paths.dir, name), { recursive: true, force: true });
  }
  return url;
}

/** A copy of the database before a newer Grafeno first opens it, made once per release. */
function keepCopy(paths: IncludedPaths, from: string): void {
  const copy = `${paths.db}.before-${INCLUDED_VERSION}`;
  if (!existsSync(paths.db) || existsSync(copy)) return;
  copyFileSync(paths.db, copy);
  writeFileSync(
    `${copy}.txt`,
    `A copy of the database made by Grafeno ${from}, before ${INCLUDED_VERSION} opened it.\n`,
  );
}

/** Stops the included Grafeno, if this agent started it. */
export function stopIncluded(paths = includedPaths()): boolean {
  if (!existsSync(paths.pid)) return false;
  const pid = Number(readFileSync(paths.pid, "utf8"));
  rmSync(paths.pid, { force: true });
  try {
    process.kill(pid);
    return true;
  } catch {
    return false;
  }
}

/**
 * The agent's own key on the included Grafeno, made with the owner token:
 * a new one, or the old one rotated (a secret is shown only once).
 */
export async function makeAgentKey(
  url: string,
  ownerToken: string,
  namespace: string,
  name = "grafeno-agent",
): Promise<string> {
  const owner = new Grafeno({ url, token: ownerToken });
  // Admin on the namespace and every one under it: each project has its own,
  // made by its first session and dropped with the project.
  const grants = [{ namespace: `${namespace}*`, role: "admin" as const }];
  const known = (await owner.keys()).find((key) => key.name === name);
  if (known) await owner.revokeKey(name);
  const made = await owner.createKey({
    name,
    grants,
    description: "Grafeno Agent's own key: its memory, and each project's",
  });
  return made.secret;
}
