import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  blockedProgram,
  ensureIncluded,
  includedAsset,
  INCLUDED_URL,
  INCLUDED_VERSION,
  olderInstalls,
  type IncludedPaths,
} from "../src/grafeno/included.js";

let dir: string;
let paths: IncludedPaths;
const exe = includedAsset()?.exe ?? "grafeno";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ga-included-"));
  paths = {
    dir,
    bin: join(dir, INCLUDED_VERSION, exe),
    db: join(dir, "memory.redb"),
    log: join(dir, "grafeno.log"),
    pid: join(dir, "grafeno.pid"),
  };
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** An older release unpacked here, with a database it wrote. */
function olderRelease(version = "0.3.0") {
  mkdirSync(join(dir, version));
  writeFileSync(join(dir, version, exe), "old program");
  writeFileSync(paths.db, "data written by the older release");
}

/** A fake system: what answers on the port, and what was done. */
function system(answering: string | undefined) {
  const done: string[] = [];
  let version = answering;
  return {
    done,
    options: {
      paths,
      say: (line: string) => done.push(`say: ${line}`),
      running: () => Promise.resolve(version),
      install: (p: IncludedPaths) => {
        done.push("install");
        mkdirSync(join(p.dir, INCLUDED_VERSION), { recursive: true });
        writeFileSync(p.bin, "new program");
        return Promise.resolve(p.bin);
      },
      stop: () => {
        done.push("stop");
        version = undefined;
        return true;
      },
      start: () => {
        done.push("start");
        version = INCLUDED_VERSION;
        return Promise.resolve(INCLUDED_URL);
      },
    },
  };
}

describe("updating the included Grafeno", () => {
  it("does nothing when this release already runs", async () => {
    const fake = system(INCLUDED_VERSION);
    expect(await ensureIncluded("owner", fake.options)).toBe(INCLUDED_URL);
    expect(fake.done).toEqual([]);
  });

  it("replaces an older release this agent started: new build first, then stop, copy, start; old builds removed", async () => {
    olderRelease();
    writeFileSync(paths.pid, "4242");
    const fake = system("0.3.0");
    expect(await ensureIncluded("owner", fake.options)).toBe(INCLUDED_URL);
    expect(fake.done).toEqual([
      `say: Updating the included Grafeno from 0.3.0 to ${INCLUDED_VERSION}…`,
      "install",
      "stop",
      "start",
    ]);
    const copy = `${paths.db}.before-${INCLUDED_VERSION}`;
    expect(readFileSync(copy, "utf8")).toBe("data written by the older release");
    expect(readFileSync(`${copy}.txt`, "utf8")).toContain("made by Grafeno 0.3.0");
    expect(existsSync(join(dir, "0.3.0"))).toBe(false);
    expect(existsSync(paths.bin)).toBe(true);
    expect(readFileSync(paths.db, "utf8")).toBe("data written by the older release"); // the data stays
  });

  it("leaves alone a Grafeno it did not start", async () => {
    olderRelease();
    const fake = system("0.5.0"); // answers, but no pid file of ours
    expect(await ensureIncluded("owner", fake.options)).toBe(INCLUDED_URL);
    expect(fake.done).toEqual([]);
    expect(existsSync(join(dir, "0.3.0"))).toBe(true);
  });

  it("updates an older release that is not running, before starting", async () => {
    olderRelease();
    const fake = system(undefined);
    await ensureIncluded("owner", fake.options);
    expect(fake.done).toEqual([
      `say: Updating the included Grafeno from 0.3.0 to ${INCLUDED_VERSION}…`,
      "install",
      "start",
    ]);
    expect(existsSync(`${paths.db}.before-${INCLUDED_VERSION}`)).toBe(true);
    expect(olderInstalls(paths)).toEqual([]);
  });

  it("only starts when this release is installed and not running, and copies nothing", async () => {
    mkdirSync(join(dir, INCLUDED_VERSION));
    writeFileSync(paths.bin, "new program");
    writeFileSync(paths.db, "data");
    const fake = system(undefined);
    await ensureIncluded("owner", fake.options);
    expect(fake.done).toEqual(["start"]);
    expect(existsSync(`${paths.db}.before-${INCLUDED_VERSION}`)).toBe(false);
  });

  it("never overwrites the copy kept the first time", async () => {
    olderRelease();
    writeFileSync(`${paths.db}.before-${INCLUDED_VERSION}`, "the first copy");
    await ensureIncluded("owner", system(undefined).options);
    expect(readFileSync(`${paths.db}.before-${INCLUDED_VERSION}`, "utf8")).toBe("the first copy");
  });
});

describe("the included release", () => {
  it("is 0.10.1, with a published checksum for this computer's build", () => {
    expect(INCLUDED_VERSION).toBe("0.10.1");
    const asset = includedAsset("win32", "x64");
    expect(asset?.file).toBe("grafeno-x86_64-pc-windows-msvc.zip");
    expect(asset?.sha256).toBe("43bd75c06edcbe8bde0d6df303b0dfa79a5b33d43c462613ecbce5f10565c096");
    expect(includedAsset("darwin", "arm64")).toBeUndefined();
  });
});

describe("a Grafeno the system will not run", () => {
  it("says why, and what to do, instead of only UNKNOWN", () => {
    const blocked = Object.assign(new Error("spawn UNKNOWN"), { code: "UNKNOWN" });
    const windows = blockedProgram(blocked, "C:\\data\\grafeno.exe", "win32");
    expect(windows).toMatch(/did not let the included Grafeno run \(UNKNOWN\)/);
    expect(windows).toMatch(/Smart App Control/);
    expect(windows).toMatch(/grafeno-windows-x64-setup\.exe/);
    expect(windows).toMatch(/\/palace/);
    const linux = blockedProgram(
      Object.assign(new Error("x"), { code: "EACCES" }),
      "/d/grafeno",
      "linux",
    );
    expect(linux).toMatch(/\(EACCES\).*may be executed/);
    expect(linux).not.toMatch(/Smart App Control/);
  });
});
