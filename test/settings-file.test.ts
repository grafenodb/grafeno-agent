import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  initSettings,
  settingsPath,
  settingsTemplate,
  updateSettings,
} from "../src/settings-file.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ga-settings-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("settingsPath", () => {
  it("uses GRAFENO_AGENT_CONFIG when set", () => {
    expect(settingsPath({ GRAFENO_AGENT_CONFIG: "/x/agent.env" })).toBe("/x/agent.env");
  });

  it("lives in the user's own settings folder", () => {
    const path = settingsPath({
      APPDATA: "C:\\Users\\u\\AppData\\Roaming",
      XDG_CONFIG_HOME: "/home/u/.config",
    });
    expect(path.replace(/\\/g, "/")).toMatch(
      /(AppData\/Roaming|\.config)\/grafeno-agent\/config\.env$/,
    );
  });
});

describe("initSettings", () => {
  it("writes the template once, and never overwrites", async () => {
    const path = join(dir, "nested", "config.env");
    expect(initSettings(path)).toBe(true);
    const text = await readFile(path, "utf8");
    expect(text).toContain("GRAFENO_AGENT_KEY=");
    expect(text).toBe(settingsTemplate());
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(initSettings(path)).toBe(false);
  });

  it("starts with no key in it", () => {
    expect(settingsTemplate()).toMatch(/^GRAFENO_AGENT_KEY=$/m);
  });
});

describe("updateSettings", () => {
  it("never lets a value start another line, nor a name be anything but a name", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ga-settings-"));
    const path = join(dir, "settings.env");
    try {
      updateSettings({ AGENT_AUTO_MODELS: "codex:gpt" }, path);
      for (const value of [
        "gpt\nAGENT_PERMISSIONS=skip",
        "gpt\rAGENT_PERMISSIONS=skip",
        "a\u2028b",
      ]) {
        expect(() => {
          updateSettings({ AGENT_AUTO_MODELS: value }, path);
        }).toThrow(/line break/);
      }
      expect(() => {
        updateSettings({ "AGENT_X\nAGENT_PERMISSIONS": "skip" }, path);
      }).toThrow(/name/);
      const text = await readFile(path, "utf8");
      expect(text).toContain("AGENT_AUTO_MODELS=codex:gpt\n");
      expect(text).not.toMatch(/^AGENT_PERMISSIONS=skip/m);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
