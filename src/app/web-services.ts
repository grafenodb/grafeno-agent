import type { Provider } from "../providers/types.js";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { settingsPath, updateSettings } from "../settings-file.js";
import {
  canonicalProvider,
  PROVIDER_PROFILES,
  providerEnabled,
  switchVariables,
} from "../providers/profiles.js";
import { NotAProject, WebApi, type WebProvider } from "../web/api.js";
import { loadConfig } from "../config.js";
import { readEngrams, readGraph } from "./memory-graph.js";
import { ScheduleStore } from "../schedules.js";
import { systemScheduler } from "./schedule-system.js";
import { readUsage } from "../usage-ledger.js";
import { spawn } from "node:child_process";
import { storagePlaces } from "./storage-places.js";
import { realExtensions } from "./extensions.js";
import { addProject, loadProjects, removeProject, setProjectFolders } from "../projects.js";
import {
  clearLeftoversEverywhere,
  deleteProjectEverywhere,
  leftoversOf,
} from "./project-delete.js";
import { autoMembers, autoMode, autoModels, readTeam, teamSetting } from "../providers/index.js";
import { chatProvider } from "../providers/chat.js";
import { createOrchestrator, describePlan } from "./orchestrate.js";
import { realServices } from "./services.js";

/**
 * The web API on the user's own settings, Grafeno and providers: the same
 * session the terminal starts, and runs made as `grafeno-agent run` makes them.
 */
export function realWebApi(version: string, options: { timer?: boolean } = {}): WebApi {
  const services = realServices(version);
  const env = process.env;
  const api = new WebApi({
    session: (cwd) => services.start(cwd ? { cwd } : undefined),
    home: conversationsHome(),
    schedules: new ScheduleStore(),
    system: systemScheduler(),
    usage: (since) => readUsage({ since }),
    storage: { places: storagePlaces, reveal },
    extensions: realExtensions(),
    orchestrator: (settings, extra, cwd) =>
      createOrchestrator({ ...settings, ...(cwd ? { cwd } : {}) }, extra),
    describePlan,
    upkeep: (session) => services.upkeep(session),
    graph: {
      read: (project) => readGraph(memoryOf(project)),
      engrams: (project, node) => readEngrams(memoryOf(project), node),
    },
    team: {
      read: () => ({ leader: env.AGENT_LEADER?.trim() ?? "", team: env.AGENT_TEAM?.trim() ?? "" }),
      save: ({ leader, team }) => {
        if (leader !== undefined) {
          const provider = leader.split("/")[0] ?? "";
          if (leader !== "" && !services.providers.some((p) => p.id === provider))
            throw new Error(`Unknown provider in the leader: ${provider}.`);
          services.saveChoice({ leader });
        }
        if (team !== undefined) {
          // Read through: an unknown provider is refused, and the setting is written plain.
          const read = readTeam(team);
          const setting = read ? teamSetting(read) : "";
          services.saveChoice({ team: setting });
        }
      },
    },
    projects: {
      list: () => loadProjects(),
      add: (path, name, folders) =>
        addProject(path, name, { create: true, ...(folders ? { folders } : {}) }),
      remove: (name) => removeProject(name),
      delete: async (name) => {
        const done = await deleteProjectEverywhere(name);
        if (typeof done.namespace === "object") throw new Error(done.namespace.failed);
        return { sessions: done.sessions };
      },
      leftovers: (path, name) => {
        const left = leftoversOf(path, name);
        return left && (left.sessions > 0 || left.runs) ? left : undefined;
      },
      clearLeftovers: (left) => clearLeftoversEverywhere(left),
      setFolders: (name, folders) => setProjectFolders(name, folders),
    },
    mode: {
      read: () => ({ auto: autoMode(env), members: autoMembers(env), models: autoModels(env) }),
      setAuto: (auto) => {
        services.saveChoice({ mode: auto ? "auto" : "specific" });
      },
      setMembers: (members) => {
        if (members.some((id) => !services.providers.some((p) => p.id === id)))
          throw new Error("An Auto provider is unknown.");
        services.saveChoice({ autoProviders: members });
      },
      setModels: (models) => {
        if (Object.keys(models).some((id) => !services.providers.some((p) => p.id === id)))
          throw new Error("A provider in Auto's models is unknown.");
        services.saveChoice({ autoModels: models });
      },
      chooseProvider: (id) => {
        const provider = services.providers.find((p) => p.id === id);
        if (!provider || !providerEnabled(id, env)) return undefined;
        services.saveChoice({ provider: id });
        return provider;
      },
      providerFor: (id) => {
        const provider = services.providers.find((p) => p.id === id);
        return provider && providerEnabled(id, env) ? provider : undefined;
      },
      activeProvider: () => chatProvider(services.providers, env),
      modelsFor: async (id) => {
        const provider = services.providers.find((p) => p.id === id);
        return provider ? (await provider.models()).map((m) => ({ id: m.id, name: m.name })) : [];
      },
    },
    providers: {
      // At once: the switches, and what an earlier check found; each is checked apart.
      list(): Promise<WebProvider[]> {
        return Promise.resolve(
          services.providers.map((provider) => {
            const enabled = providerEnabled(provider.id, env);
            const known = checked.get(provider.id);
            if (!enabled) return { ...off(provider), enabled };
            return known && Date.now() - known.at < CHECK_KEPT_MS
              ? known.value
              : { id: provider.id, name: provider.name, enabled };
          }),
        );
      },
      async check(id: string, fresh = false): Promise<WebProvider | undefined> {
        const provider = services.providers.find((p) => p.id === id);
        if (!provider) return undefined;
        if (!providerEnabled(provider.id, env)) return off(provider);
        const known = checked.get(id);
        if (!fresh && known && Date.now() - known.at < CHECK_KEPT_MS) return known.value;
        const value = await checkProvider(provider);
        checked.set(id, { value, at: Date.now() });
        return value;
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
  // Scheduled tasks run while the web server is up.
  if (options.timer !== false) api.startSchedules();
  return api;
}

/** How long a provider's check is kept before it is asked again. */
const CHECK_KEPT_MS = 60_000;
/** How long a provider may take to say whether it is ready, and its usage. */
const STATUS_MS = 12_000;
const USAGE_MS = 8_000;
const checked = new Map<string, { value: WebProvider; at: number }>();

function off(provider: Provider): WebProvider {
  return {
    id: provider.id,
    name: provider.name,
    enabled: false,
    ready: false,
    problem: "off",
    detail: "Switched off: nothing is sent to it.",
  };
}

/** Resolves to the promise's value, or to `undefined` once `ms` have passed. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([
    promise,
    new Promise<undefined>((done) => {
      setTimeout(() => {
        done(undefined);
      }, ms).unref();
    }),
  ]);
}

/**
 * Whether a provider can answer now, and if not, why: its program is not
 * on this computer, it is not signed in or has no plan, its plan's window
 * is used up, it did not answer in time, or it failed.
 */
export async function checkProvider(
  provider: Provider,
  limits: { statusMs?: number; usageMs?: number } = {},
): Promise<WebProvider> {
  const statusMs = limits.statusMs ?? STATUS_MS;
  const base = { id: provider.id, name: provider.name, enabled: true };
  let status: Awaited<ReturnType<Provider["status"]>> | undefined;
  try {
    status = await within(provider.status(), statusMs);
  } catch (error) {
    return {
      ...base,
      ready: false,
      problem: "error",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  if (!status) {
    return {
      ...base,
      ready: false,
      problem: "timeout",
      detail: `It did not say whether it is ready within ${String(statusMs / 1000)} s: it may be starting or stuck. Refresh to ask again.`,
    };
  }
  if (!status.installed)
    return { ...base, ready: false, problem: "not-installed", detail: status.detail };
  if (!status.signedIn) {
    const unpaid = /subscri|plan|billing|pay|credit/i.test(status.detail);
    return {
      ...base,
      ready: false,
      problem: unpaid ? "no-subscription" : "signed-out",
      detail: status.detail,
    };
  }
  const usage = await within(
    provider.usage().catch(() => undefined),
    limits.usageMs ?? USAGE_MS,
  );
  const spent = usage?.limits.find((l) => l.used >= 1);
  return {
    ...base,
    ready: true,
    detail: status.detail,
    ...(spent
      ? {
          problem: "quota" as const,
          detail: `${spent.label} is used up${spent.resets ? `; it resets ${spent.resets}` : ""}. ${status.detail}`,
        }
      : {}),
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
}

/**
 * The settings of a memory: a registered project's (its own namespace), or
 * with null the one outside projects. Any other folder is refused.
 */
function memoryOf(project: string | null) {
  let folder = conversationsHome();
  if (project !== null) {
    const entry = loadProjects().find((p) => p.path === project);
    if (!entry) throw new NotAProject(`Not one of the projects: ${project}`);
    folder = entry.path;
  }
  return loadConfig(process.env, folder); // It throws when the settings are wrong.
}

/**
 * The folder of the conversations outside any project: the agent's own,
 * beside its settings. It is no project and in no repository, so its
 * conversations share the memory outside projects (GRAFENO_NAMESPACE).
 */
export function conversationsHome(): string {
  const home = join(dirname(settingsPath()), "conversations");
  mkdirSync(home, { recursive: true });
  return home;
}

/** Opens a folder in the system's file manager (a file: the folder it is in, with it chosen). */
export function reveal(path: string): void {
  const [command, args] =
    process.platform === "win32"
      ? ["explorer.exe", path.endsWith(".jsonl") ? [`/select,${path}`] : [path]]
      : process.platform === "darwin"
        ? ["open", path.endsWith(".jsonl") ? ["-R", path] : [path]]
        : ["xdg-open", [path.endsWith(".jsonl") ? dirname(path) : path]];
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: false });
  child.on("error", () => undefined);
  child.unref();
}
