import { updateSettings } from "../settings-file.js";
import {
  canonicalProvider,
  PROVIDER_PROFILES,
  providerEnabled,
  switchVariables,
} from "../providers/profiles.js";
import { WebApi, type WebProvider } from "../web/api.js";
import { createOrchestrator, describePlan } from "./orchestrate.js";
import { realServices } from "./services.js";

/**
 * The web API on the user's own settings, Grafeno and providers: the same
 * session the terminal starts, and runs made as `grafeno-agent run` makes them.
 */
export function realWebApi(version: string): WebApi {
  const services = realServices(version);
  const env = process.env;
  return new WebApi({
    session: () => services.start(),
    orchestrator: (settings, extra) => createOrchestrator(settings, extra),
    describePlan,
    providers: {
      async list(): Promise<WebProvider[]> {
        return Promise.all(
          services.providers.map(async (provider) => {
            const status = await provider.status().catch((error: unknown) => ({
              installed: false,
              signedIn: false,
              detail: error instanceof Error ? error.message : String(error),
            }));
            const enabled = providerEnabled(provider.id, env);
            const ready = enabled && status.installed && status.signedIn;
            // Asked only of a provider that can answer: switched on and signed in.
            const usage = ready ? await provider.usage().catch(() => undefined) : undefined;
            return {
              id: provider.id,
              name: provider.name,
              enabled,
              ready,
              detail: status.detail,
              ...(usage
                ? {
                    usage: {
                      limits: usage.limits.map((l) => ({
                        label: l.label,
                        used: l.used,
                        ...(l.resets === undefined ? {} : { resets: l.resets }),
                      })),
                      ...(usage.note === undefined ? {} : { note: usage.note }),
                      at: usage.at.toISOString(),
                    },
                  }
                : {}),
            };
          }),
        );
      },
      setEnabled(name: string, enabled: boolean): string | undefined {
        const id = canonicalProvider(name);
        if (!services.providers.some((p) => p.id === id)) return undefined;
        // Every switch of the provider, as `grafeno-agent providers enable|disable` sets them.
        const values = Object.fromEntries(
          switchVariables(id).map((variable) => [variable, enabled ? "true" : "false"]),
        );
        updateSettings(values);
        for (const [variable, value] of Object.entries(values)) env[variable] = value;
        const shown = PROVIDER_PROFILES[id]?.shownAs ?? id;
        return enabled
          ? `${shown} is switched on.`
          : `${shown} is switched off: no session, run or fallback uses it, starting now.`;
      },
    },
  });
}
