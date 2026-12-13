import { describe, expect, it } from "vitest";
import { checkProvider } from "../../src/app/web-services.js";
import { FakeModel } from "../../src/model/index.js";
import type { Provider, ProviderStatus, ProviderUsage } from "../../src/providers/types.js";

function fake(
  status: () => Promise<ProviderStatus>,
  usage: () => Promise<ProviderUsage | undefined> = () => Promise.resolve(undefined),
): Provider {
  return {
    id: "codex",
    name: "Codex",
    signIn: "",
    status,
    models: () => Promise.resolve([]),
    efforts: () => [],
    usage,
    modelName: (id) => id,
    create: () => new FakeModel({ turns: [] }),
  };
}

describe("a provider's check", () => {
  it("says why it cannot answer: not installed, signed out, no plan, failed, or too slow", async () => {
    const cases: [() => Promise<ProviderStatus>, string][] = [
      [
        () =>
          Promise.resolve({ installed: false, signedIn: false, detail: "Codex was not found." }),
        "not-installed",
      ],
      [
        () =>
          Promise.resolve({
            installed: true,
            signedIn: false,
            detail: "Sign in with codex login.",
          }),
        "signed-out",
      ],
      [
        () =>
          Promise.resolve({
            installed: true,
            signedIn: false,
            detail: "This account has no subscription.",
          }),
        "no-subscription",
      ],
      [() => Promise.reject(new Error("spawn EPERM")), "error"],
      [() => new Promise<ProviderStatus>(() => undefined), "timeout"],
    ];
    for (const [status, problem] of cases) {
      const found = await checkProvider(fake(status), { statusMs: 50 });
      expect(found).toMatchObject({ ready: false, problem });
      expect(found.detail).toBeTruthy();
    }
  });

  it("is ready with its usage, and says so when its window is spent", async () => {
    const ok = () => Promise.resolve({ installed: true, signedIn: true, detail: "Signed in." });
    const at = new Date();
    const fine = await checkProvider(
      fake(ok, () => Promise.resolve({ limits: [{ label: "5 h", used: 0.4 }], at })),
    );
    expect(fine.ready).toBe(true);
    expect(fine.problem).toBeUndefined();
    expect(fine.usage?.limits[0]?.used).toBe(0.4);
    const spent = await checkProvider(
      fake(ok, () =>
        Promise.resolve({ limits: [{ label: "5 h", used: 1, resets: "in 2 h" }], at }),
      ),
    );
    expect(spent).toMatchObject({ ready: true, problem: "quota" });
    expect(spent.detail).toMatch(/^5 h is used up; it resets in 2 h/);
    // Usage that never answers does not hold the check back.
    expect(
      await checkProvider(
        fake(ok, () => new Promise(() => undefined)),
        { usageMs: 50 },
      ),
    ).toMatchObject({ ready: true });
  });
});
