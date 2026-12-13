import { useCallback, useEffect, useRef } from "react";
import { get } from "./api.js";
import { useRemembered } from "./remembered.js";

/** Why a provider cannot answer now. */
export type ProviderProblem =
  "off" | "not-installed" | "signed-out" | "no-subscription" | "quota" | "timeout" | "error";

/** A provider as the server lists it; `ready` is unset until it is checked. */
export interface ProviderEntry {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly ready?: boolean;
  readonly detail?: string;
  readonly problem?: ProviderProblem;
  readonly usage?: {
    readonly limits: readonly {
      readonly label: string;
      readonly used: number;
      readonly resets?: string;
    }[];
    readonly note?: string;
    readonly at: string;
  };
}

/** A short label for each problem, for a badge. */
export const PROBLEM_LABELS: Record<ProviderProblem, string> = {
  off: "Switched off",
  "not-installed": "Not installed here",
  "signed-out": "Not signed in",
  "no-subscription": "No plan or subscription",
  quota: "Usage limit reached",
  timeout: "Did not answer in time",
  error: "Failed",
};

/**
 * The providers, listed at once, each filled in when its own check answers:
 * a slow or missing program never holds the others back.
 */
export function useProviderChecks(): {
  providers: readonly ProviderEntry[] | undefined;
  /** Lists them again; `fresh` asks each provider again instead of using a recent check. */
  refresh: (fresh?: boolean) => Promise<void>;
} {
  const [providers, setProviders] = useRemembered<readonly ProviderEntry[]>("providers");
  // Only the latest listing fills in: an older check that answers late is dropped.
  const round = useRef(0);
  const refresh = useCallback(async (fresh = false) => {
    const mine = ++round.current;
    const listed = (await get<{ providers: ProviderEntry[] }>("/api/providers")).providers;
    if (mine !== round.current) return;
    setProviders(listed);
    for (const entry of listed) {
      if (!entry.enabled || (entry.ready !== undefined && !fresh)) continue;
      void get<ProviderEntry>(
        `/api/providers/${encodeURIComponent(entry.id)}/status${fresh ? "?fresh=1" : ""}`,
      ).then(
        (found) => {
          if (mine !== round.current) return;
          setProviders((list) => list?.map((p) => (p.id === found.id ? found : p)));
        },
        (reason: unknown) => {
          if (mine !== round.current) return;
          setProviders((list) =>
            list?.map((p) =>
              p.id === entry.id
                ? {
                    ...p,
                    ready: false,
                    problem: "error",
                    detail: reason instanceof Error ? reason.message : String(reason),
                  }
                : p,
            ),
          );
        },
      );
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { providers, refresh };
}
