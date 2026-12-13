import { recordUsage } from "../usage-ledger.js";
import { readAssignee } from "../orchestrator/plan.js";
import { canonicalProvider, providerEnabled } from "../providers/profiles.js";
import { deliveryMode } from "../orchestrator/orchestrator.js";
import { routingMode } from "../orchestrator/router.js";
import { loadConfig } from "../config.js";
import { detectProject } from "../memory/project.js";
import { grafenoVault } from "../memory/vault.js";
import { Orchestrator, type OrchestratorOptions } from "../orchestrator/orchestrator.js";
import { exploreOn, exploreShare, routerMode } from "../orchestrator/learned.js";
import type { RunLimits } from "../orchestrator/limits.js";
import { TASK_KINDS, type TaskKind } from "../orchestrator/plan.js";
import type { Planned } from "../orchestrator/planner.js";
import type { Autonomy } from "../orchestrator/policy.js";
import type { Route } from "../orchestrator/router.js";
import {
  affinityFor,
  autoMode,
  autoModels,
  chosenProviders,
  KNOWN_PROVIDERS,
  readTeam,
} from "../providers/index.js";
import type { Provider } from "../providers/types.js";
import { checkGrafeno } from "../startup.js";
import { embedderFor, prepareGrafeno } from "./services.js";

export interface OrchestrateSettings {
  readonly mode?: Autonomy;
  readonly workers?: number;
  /** Every task on the light tier at low effort, the planner too: the cheapest run. */
  readonly light?: boolean;
  readonly provider?: Provider;
  /** Tasks of these kinds go to this provider, when it is ready. */
  readonly providerFor?: Partial<Record<TaskKind, string>>;
  /** The providers, in order of preference; default: AGENT_PROVIDERS. */
  readonly providers?: readonly Provider[];
  /**
   * General Auto: every ready provider as one pool, with affinities by task
   * kind; default: AGENT_PROVIDERS=auto.
   */
  readonly auto?: boolean;
  /** Limits for the whole run (phase D2). */
  readonly limits?: RunLimits;
  /** Cross review (phase D5): a reviewer on another model may send tasks back. */
  readonly review?: boolean;
  /** The run's leader (`provider/model`); default: AGENT_LEADER. */
  readonly leader?: string;
  /**
   * The run's team, apart from its leader (`provider/model,provider`): the
   * providers and models that take the tasks; default: AGENT_TEAM, else the
   * providers chosen (AGENT_PROVIDERS, or Auto's).
   */
  readonly team?: string;
  readonly cwd?: string;
}

/**
 * An orchestrator on the user's settings: their Grafeno (memory), their
 * provider, the project of the folder it runs in.
 */
export async function createOrchestrator(
  settings: OrchestrateSettings,
  extra: Partial<OrchestratorOptions> = {},
): Promise<Orchestrator> {
  const cwd = settings.cwd ?? process.cwd();
  // The project (and its namespace) of the folder it runs in, not the process's.
  const config = await prepareGrafeno(loadConfig(process.env, cwd));
  await checkGrafeno(config);
  const project = detectProject(cwd, config.project);
  const embedder = await embedderFor(config.embedder, () => undefined);
  const light = settings.light === true;
  const workers = teamOptions(settings) ?? providerOptions(settings);
  return new Orchestrator({
    ...workers,
    onUsage: (note, usage) => {
      recordUsage({ ...note, project: project.path ?? cwd, source: "run" }, usage);
    },
    ...(settings.providerFor ? { providerFor: settings.providerFor } : {}),
    router: routerMode(process.env.AGENT_ROUTER),
    ...(settings.limits ? { limits: settings.limits } : {}),
    ...(settings.review ? { review: true } : {}),
    // A leader may come from outside the workers: it leads, and takes no task.
    ...leaderOption(
      settings.leader ?? process.env.AGENT_LEADER,
      workers.providers ?? [workers.provider],
    ),
    ...(process.env.AGENT_LEADER_AUDIT?.trim().toLowerCase() === "all"
      ? { leaderAudit: "all" as const }
      : {}),
    ...(process.env.AGENT_CHECK_REPAIR?.trim().toLowerCase() === "false"
      ? { checkRepair: false }
      : {}),
    ...(exploreOn(process.env.AGENT_ROUTER_EXPLORE)
      ? { explore: { share: exploreShare(process.env.AGENT_ROUTER_EXPLORE) } }
      : { explore: false }),
    ...((settings.auto ?? autoMode(process.env))
      ? { auto: true, affinity: affinityFor(process.env.AGENT_AFFINITY, TASK_KINDS) }
      : {}),
    project,
    projectRoot: project.path ?? cwd,
    vault: grafenoVault(config),
    secrets: [config.agentKey, process.env.GRAFENO_OWNER_TOKEN ?? ""].filter(Boolean),
    mode: settings.mode ?? "controlled",
    routing: routingMode(process.env.AGENT_ROUTING),
    delivery: deliveryMode(process.env.AGENT_DELIVERY),
    models: autoModels(),
    maxWorkers: settings.workers ?? 3,
    ...(embedder ? { embedder } : {}),
    ...(light
      ? {
          profiles: Object.fromEntries(
            [
              "architecture",
              "backend",
              "debug",
              "frontend",
              "refactor",
              "review",
              "tests",
              "docs",
            ].map((kind) => [kind, { tier: "light", effort: "low" }]),
          ),
        }
      : {}),
    ...extra,
  });
}

/** The provider (phase A) or providers (phase B) of a run, from the settings. */
function providerOptions(settings: OrchestrateSettings): {
  provider: Provider;
  providers?: readonly Provider[];
} {
  if (settings.provider && !settings.providers) return { provider: settings.provider };
  const providers = settings.providers ?? chosenProviders();
  const first = providers[0];
  if (!first) {
    throw new Error(
      autoMode(process.env)
        ? "Auto includes no provider yet: choose them in /connect (space marks one), or set AGENT_AUTO_PROVIDERS."
        : "No provider is chosen: set AGENT_PROVIDERS",
    );
  }
  return providers.length > 1 ? { provider: first, providers } : { provider: first };
}

/**
 * The run's team (its own setting, else AGENT_TEAM), as the orchestrator's
 * providers and the only models each may use; undefined without one, so
 * the providers chosen as before take the tasks. Explicit `providers` (the
 * command line's `--providers`) win over AGENT_TEAM, never over `team`.
 */
function teamOptions(settings: OrchestrateSettings):
  | {
      provider: Provider;
      providers?: readonly Provider[];
      workerModels: Readonly<Record<string, readonly string[]>>;
    }
  | undefined {
  const setting =
    settings.team ?? (settings.providers || settings.provider ? undefined : process.env.AGENT_TEAM);
  const team = readTeam(setting);
  if (!team) return undefined;
  const providers = team.providers.map((id) => (KNOWN_PROVIDERS[id] as () => Provider)());
  const first = providers[0];
  if (!first) return undefined;
  return {
    provider: first,
    ...(providers.length > 1 ? { providers } : {}),
    workerModels: team.models,
  };
}

/**
 * The run's leader from a setting such as `codex/gpt-6-astra` or
 * `claude-code` (its own model). With a team that does not include its
 * provider, the leader's provider comes along apart: it leads and takes no task.
 */
export function leaderOption(
  setting: string | undefined,
  team?: readonly Provider[],
): {
  leader?: { provider: string; model?: string };
  leaderProvider?: Provider;
} {
  const assignee = readAssignee(setting ?? "");
  if (!assignee) return {};
  const provider = canonicalProvider(assignee.provider);
  const outside =
    team !== undefined &&
    !team.some((p) => p.id === provider) &&
    provider in KNOWN_PROVIDERS &&
    providerEnabled(provider, process.env);
  return {
    leader: { provider, ...(assignee.model ? { model: assignee.model } : {}) },
    ...(outside ? { leaderProvider: (KNOWN_PROVIDERS[provider] as () => Provider)() } : {}),
  };
}

/** A plan, as lines for a person: each task, what it waits for, and the model it will get. */
export function describePlan(
  planned: Planned & {
    routes: Map<string, Route>;
    planner?: string;
    leader?: string;
    leaderMissing?: string;
  },
): string[] {
  const lines = [
    `Goal: ${planned.plan.goal}`,
    ...(planned.leader
      ? [`Leader: ${planned.leader} · planned it, gave out the tasks, and audits each one`]
      : planned.planner
        ? [`Planned by ${planned.planner}`]
        : []),
    ...(planned.leaderMissing
      ? [
          `The leader chosen (${planned.leaderMissing}) is switched off or unknown: the router chose the planner, and no task is audited by a leader.`,
        ]
      : []),
    "",
  ];
  // With tasks on more than one provider, each model is named with its provider.
  const providerOf = (route: Route | undefined) =>
    route?.kind === "run" && "provider" in route && typeof route.provider === "string"
      ? route.provider
      : undefined;
  const providers = new Set([...planned.routes.values()].map(providerOf).filter(Boolean));
  for (const id of planned.order) {
    const task = planned.plan.tasks.find((t) => t.id === id);
    if (!task) continue;
    const route = planned.routes.get(id);
    const prefix = providers.size > 1 && providerOf(route) ? `${String(providerOf(route))}/` : "";
    const model =
      route?.kind === "run"
        ? `${prefix}${route.model}${route.effort ? ` · ${route.effort}` : ""}`
        : route
          ? `held: ${route.reason}`
          : "";
    const waits = task.dependsOn.length > 0 ? `  after ${task.dependsOn.join(", ")}` : "";
    lines.push(`  ${task.id.padEnd(22)} ${task.kind.padEnd(12)} ${model.padEnd(18)}${waits}`);
    lines.push(`  ${" ".repeat(22)} ${task.title}`);
  }
  if (planned.plan.risks.length > 0) lines.push("", `Risks: ${planned.plan.risks.join("; ")}`);
  return lines;
}
