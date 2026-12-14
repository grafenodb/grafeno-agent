import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentSession } from "../../src/app/session.js";
import type { Config } from "../../src/config.js";
import { FakeModel } from "../../src/model/index.js";
import type { Provider } from "../../src/providers/types.js";
import { SessionStore } from "../../src/sessions/store.js";
import { FakeVault } from "../memory/fake-vault.js";

const config: Config = {
  grafenoMode: "external",
  grafenoUrl: "http://grafeno.test:7810",
  agentKey: "gk_test_0123456789abcdef",
  namespace: "test",
  model: "fake",
  embedder: "none",
  palace: "shared",
};

describe("freeing the model's context", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ga-fresh-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts the next message in a fresh conversation, carrying the end of this one", async () => {
    const opened: string[][] = [];
    const provider: Provider = {
      id: "fake",
      name: "Fake",
      signIn: "",
      status: () => Promise.resolve({ installed: true, signedIn: true, detail: "ok" }),
      models: () => Promise.resolve([]),
      efforts: () => [],
      usage: () => Promise.resolve(undefined),
      modelName: (m) => m,
      // Each model is a new conversation: what it was sent is recorded.
      create: () => {
        const seen: string[] = [];
        opened.push(seen);
        return new FakeModel({
          turns: [
            [
              {
                say: (c) => {
                  seen.push(c.message);
                  return "noted";
                },
              },
            ],
          ],
        });
      },
    };
    const session = await AgentSession.start({
      config,
      identity: { name: "grafeno-agent-test", ownOnly: true },
      vault: new FakeVault(),
      store: new SessionStore(join(dir, "sessions"), [config.agentKey]),
      cwd: dir,
      provider,
      tools: () => [],
    });
    await session.send("The project is called Orion.");
    expect(opened).toHaveLength(1);
    const said = await session.freeContext("asked for (/fresh)");
    expect(said).toContain("Started a fresh conversation: asked for (/fresh)");
    await session.send("What is it called?");
    // A new conversation, given the end of the one before as data.
    expect(opened).toHaveLength(2);
    expect(opened[1]?.[0]).toContain("Orion");
    expect(opened[1]?.[0]).toContain("What is it called?");
    await session.close();
  });

  it("a new conversation after work carries how it ended into a checkpoint, for the next agent", async () => {
    const vault = new FakeVault();
    const provider: Provider = {
      id: "codex",
      name: "Codex",
      signIn: "",
      status: () => Promise.resolve({ installed: true, signedIn: true, detail: "ok" }),
      models: () => Promise.resolve([]),
      efforts: () => [],
      usage: () => Promise.resolve(undefined),
      modelName: (m) => m,
      create: () =>
        new FakeModel({
          turns: [[{ context: 9000, window: 100_000 }, { say: "Parser done; tests pass." }]],
        }),
    };
    const session = await AgentSession.start({
      config,
      vault,
      store: new SessionStore(join(dir, "sessions"), [config.agentKey]),
      cwd: dir,
      provider,
      tools: () => [],
    });
    // Nothing said yet: nothing to carry.
    await session.newConversation();
    expect(vault.called("checkpoint")).toHaveLength(0);
    await session.send("Write the CSV parser");
    const resumesBefore = vault.called("resume").length;
    expect(session.conversationTurns).toBe(1);
    expect(session.context).toEqual({ used: 9000, window: 100_000 });
    await session.newConversation();
    // The session's turns go on; the new conversation's are its own, and none of the last one's context.
    expect(session.turns).toBe(1);
    expect(session.conversationTurns).toBe(0);
    expect(session.context).toBeUndefined();
    const saved = vault.called("checkpoint");
    expect(saved).toHaveLength(1);
    expect(String(saved[0]?.summary)).toContain(
      'Last conversation: "Write the CSV parser" with Codex; last asked: Write the CSV parser; it ended with: Parser done; tests pass.',
    );
    // The resume is read again for the next conversation.
    expect(vault.called("resume").length).toBeGreaterThan(resumesBefore);
    await session.close();
  });

  it("tells the model to use memory quietly", async () => {
    const vault = new FakeVault();
    const session = await AgentSession.start({
      config,
      vault,
      store: new SessionStore(join(dir, "sessions"), [config.agentKey]),
      cwd: dir,
      provider: {
        id: "fake",
        name: "Fake",
        signIn: "",
        status: () => Promise.resolve({ installed: true, signedIn: true, detail: "ok" }),
        models: () => Promise.resolve([]),
        efforts: () => [],
        usage: () => Promise.resolve(undefined),
        modelName: (m) => m,
        create: () => new FakeModel({ turns: [[{ say: "ok" }]] }),
      },
      tools: () => [],
    });
    expect(session.memory.systemPrompt("")).toContain("Use memory quietly");
    await session.close();
  });
});
