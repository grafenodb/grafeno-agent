import { describe, expect, it } from "vitest";
import { TASK_KINDS } from "../../src/orchestrator/plan.js";
import {
  allProviders,
  API_KEY_PROVIDERS,
  autoMembers,
  chosenProviders,
  providerForKinds,
  readTeam,
  teamSetting,
  isAuto,
  providerIds,
} from "../../src/providers/index.js";

describe("choosing providers", () => {
  it("uses Auto unless AGENT_PROVIDERS says otherwise, with nothing in it until chosen", () => {
    // Nothing set: Auto, with what the user put in it (nothing yet).
    expect(providerIds(undefined, {})).toEqual([]);
    expect(providerIds(" ", { AGENT_AUTO_PROVIDERS: "codex" })).toEqual(["codex"]);
    expect(isAuto(undefined)).toBe(true);
    expect(isAuto("")).toBe(true);
    expect(isAuto("claude-code")).toBe(false);
    expect(chosenProviders({}).map((p) => p.id)).toEqual([]);
    expect(chosenProviders({ AGENT_PROVIDERS: "claude-code" }).map((p) => p.id)).toEqual([
      "claude-code",
    ]);
  });

  it("keeps the order given, once each, and refuses one it does not know", () => {
    expect(providerIds("codex, claude-code, codex")).toEqual(["codex", "claude-code"]);
    expect(() => providerIds("claude-code,gpt-api")).toThrow(/Unknown provider gpt-api/);
  });

  it("shows every known provider in /connect, the chosen ones first", () => {
    const ids = allProviders({ AGENT_PROVIDERS: "codex" }).map((p) => p.id);
    // The chosen first, then every other known connection, each once.
    expect(ids.slice(0, 2)).toEqual(["codex", "claude-code"]);
    expect(ids).toEqual(
      expect.arrayContaining(["claude-api", "gemini", "openrouter", "copilot", "deepseek"]),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("lets the user choose what Auto includes; an API-key provider only when named", () => {
    expect(autoMembers({})).toEqual([]);
    expect(API_KEY_PROVIDERS).toEqual(
      expect.arrayContaining(["claude-api", "gemini", "openrouter", "deepseek", "kimi-plan"]),
    );
    expect(API_KEY_PROVIDERS).not.toContain("copilot");
    expect(autoMembers({ AGENT_AUTO_PROVIDERS: " claude-code , gemini, gemini " })).toEqual([
      "claude-code",
      "gemini",
    ]);
    expect(() => autoMembers({ AGENT_AUTO_PROVIDERS: "claude-code,gpt" })).toThrow(
      /unknown provider: gpt/,
    );
    // A named provider's list is the user's, Auto or not.
    expect(providerIds("openrouter", {})).toEqual(["openrouter"]);
  });

  it("reads which provider takes which kind of task", () => {
    expect(providerForKinds("tests=codex, docs=codex", TASK_KINDS)).toEqual({
      tests: "codex",
      docs: "codex",
    });
    expect(() => providerForKinds("poems=codex", TASK_KINDS)).toThrow(/kind=provider/);
    expect(() => providerForKinds("tests=openai-api", TASK_KINDS)).toThrow(/kind=provider/);
  });
});

describe("readTeam", () => {
  it("reads providers and the models each may use; a model id may hold / and :", () => {
    const team = readTeam("codex/gpt-6-sol, lmstudio/qwen/qwen4-35b-a3b,lmstudio/qwen2.5:7b,codex");
    expect(team).toEqual({
      providers: ["codex", "lmstudio"],
      models: { codex: ["gpt-6-sol"], lmstudio: ["qwen/qwen4-35b-a3b", "qwen2.5:7b"] },
    });
    expect(teamSetting(team ?? { providers: [], models: {} })).toBe(
      "codex/gpt-6-sol,lmstudio/qwen/qwen4-35b-a3b,lmstudio/qwen2.5:7b",
    );
    expect(readTeam("claude-code")).toEqual({ providers: ["claude-code"], models: {} });
    expect(readTeam("")).toBeUndefined();
    expect(readTeam(undefined)).toBeUndefined();
  });

  it("refuses an unknown provider, or a model id with spaces or separators", () => {
    expect(() => readTeam("nobody/x")).toThrow(/unknown provider/);
    expect(() => readTeam("codex/gpt 6")).toThrow(/model id/);
    expect(() => readTeam("codex/a;b")).toThrow(/model id/);
  });
});
