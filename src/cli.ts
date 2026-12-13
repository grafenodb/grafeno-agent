#!/usr/bin/env node
import { recordUsage } from "./usage-ledger.js";
import { applyNoColor } from "./tui/colors.js";
import { TASK_KINDS } from "./orchestrator/plan.js";
import {
  isAuto,
  KNOWN_PROVIDERS,
  PROVIDER_SECRET_ENV,
  providerForKinds,
  providerIds,
  readTeam,
  teamSetting,
} from "./providers/index.js";
import type { Provider } from "./providers/types.js";
import { existsSync, readFileSync } from "node:fs";
import { Agent } from "./agent/agent.js";
import { SYSTEM_PROMPT } from "./agent/builtin-tools.js";
import { ToolRegistry } from "./agent/tools.js";
import { detectLanguage, withLanguage } from "./agent/language.js";
import {
  decide,
  isPermissionMode,
  PERMISSION_MODES,
  settingsPermissionMode,
  type PermissionMode,
} from "./agent/permissions.js";
import { runChat } from "./chat.js";
import { ConfigError, describeConfig, loadConfig, type Config } from "./config.js";
import type { Embedder } from "./embed/types.js";
import { initSettings, loadSettings, settingsPath } from "./settings-file.js";
import { projectTools, toolsPrompt } from "./tools/index.js";
import { Workspace } from "./tools/workspace.js";
import { MemorySession, type Project } from "./memory/session.js";
import { detectProject } from "./memory/project.js";
import { describeUpkeep, upkeep } from "./memory/upkeep.js";
import { grafenoVault, type Vault } from "./memory/vault.js";
import { createModel } from "./model/index.js";
import { StartupError, checkGrafeno, type AgentIdentity } from "./startup.js";
import { embedderFor, prepareGrafeno, realServices } from "./app/services.js";
import { CHAT_CONTINUE_ROUNDS, CHAT_STEPS } from "./app/session.js";
import { createInterface } from "node:readline/promises";
import { createOrchestrator, describePlan, type OrchestrateSettings } from "./app/orchestrate.js";
import type { Orchestrator, OrchestratorOptions } from "./orchestrator/orchestrator.js";
import { AUTONOMY, type Autonomy, type Question } from "./orchestrator/policy.js";
import { describeReport } from "./orchestrator/telemetry.js";
import { describeResumeStats, resumeCompact } from "./app/resume.js";
import { describeReplan } from "./orchestrator/replan.js";
import { describeDelivery } from "./orchestrator/deliver.js";

const USAGE = `Usage: grafeno-agent <command>

Run it in the project you want help with.

Commands:
  chat     Talk with the agent (the default). In a terminal it opens the full
           interface; --plain (or piped input) talks line by line.
  init     Set up: --include-grafeno (Grafeno runs on this computer), or
           --grafeno-url <url> --key <key> (a Grafeno server you have).
  check    Check the settings, that Grafeno answers and that the agent's key works.
  mcp [add|remove|enable|disable]
                 External MCP servers (mcp.json next to the settings): their tools reach
                 the agent, asking you before they change anything. A server is checked
                 when it is added. grafeno-agent mcp help says more.
  sessions [delete <id>]
                 The project's conversations; delete one for good (asked first, unless
                 --yes). /resume in the interface does the same (d, or [delete]).
  projects [add|new|remove|folders]
                 Your projects (a name and a folder each): /projects in the interface opens
                 one, a session in its folder, with its own conversations, runs and memory
                 (its own namespace in Grafeno, shared by its sessions). remove <name>
                 deletes it: its namespace, conversations and runs (asked first, unless
                 --yes); never its folder. folders <name> [folder...] shows or sets the
                 other folders it works in. add/new over what an earlier project of the
                 name left asks to go on with it or start afresh (--keep, --fresh).
  plugins [enable|disable] <id>
                 Services the agent works with, as you: github, gitlab. Off until you turn
                 one on; each is checked first, with the service's own documented sign-in
                 (the official gh / glab CLI's, or a token you made). Reading runs at once,
                 anything that changes something asks you first.
  skills [add|find|remove|update|new|check]
                 The skills the agent uses (.agents/skills, ~/.agents/skills,
                 ~/.config/agents/skills): install with the Skills CLI (npx skills),
                 or write your own. grafeno-agent skills help says more.
  sandbox [status|list|create|inspect|stop|destroy|cleanup]
                 Grafeno Sandbox: what isolates the agent's commands here (namespaces,
                 Landlock, seccomp, cgroups on Linux; sandbox-exec on macOS; AppContainer
                 and Job Objects on Windows), and the kept sandboxes. AGENT_SANDBOX=auto|required|off.
  local [add|check|model|remove]
                 Local models and self-hosted servers: Ollama, LM Studio, Bionic, any
                 OpenAI-compatible endpoint. add <kind> <url> [--id i] [--model m]
                 [--key-env VAR] checks the server first; check <id> shows its models and
                 what each can do. /connect local does the same in the interface.
  providers [enable|disable|install] <name>
                 Each provider: how it signs in, switched on or off, ready or why not.
                 disable switches one off at once (claude-code-local, for example);
                 install claude-api installs the Claude Agent SDK it needs.
  login claude-api | login gemini | login openrouter
                 A provider reached with your own API key: the key is checked with the
                 provider before it is kept, in the system's secure store (never in
                 Grafeno). Gemini: its tier (free or paid). OpenRouter: free models only
                 (the default) or paid ones. Either may join Auto only if you say so.
                 logout <provider> removes it. Claude and Codex sign in with their own programs.
  files          Where the agent keeps what it makes: conversations, attached files,
                 runs, the usage ledger and its settings. The web's right panel shows the same.
  stats [--days N]
                 What the agent spent in the last N days (default 7): its busiest
                 models and projects, tokens as each provider reported them, and
                 the money pay-per-token providers said. The web's home shows the same.
  schedules [run-due | install [--every N] | uninstall | status]
                 The scheduled tasks; install has Windows' Task Scheduler
                 run them (every 5 minutes) also with the web server off.
  web [--port N] [--no-open]
                 The web interface's server, on this computer only (127.0.0.1, port 7820
                 or AGENT_WEB_PORT). It opens a link that pairs the browser once; a paired
                 browser keeps working. web devices lists the paired browsers;
                 web devices --forget <id> unpairs one. (Phase E1: pairing only.)
  version  Show the version.
  upkeep  Look after the project's memory: duplicates, contradictions, the palace's
          arrangement. Add --apply to carry out the safe fixes.
  run "<request>"  Plan the request and run it with several workers, each in its own
          git worktree; the work lands on an integration branch for you to merge.
          --mode supervised|controlled|extended (default controlled), --workers N
          (default 3), --light (light models, low effort), --yes (no confirmation),
          --providers claude-code,codex, or --providers auto (default AGENT_PROVIDERS, auto)
          (General Auto: every ready provider as one pool, each task kind to its
          affinity, AGENT_AFFINITY), --provider-for tests=codex,docs=codex (which
          provider takes a kind of task). Limits for the whole run: --max-tokens N
          (reported input + output), --max-work M (minutes of work), --max-retries N
          (failed attempts); reaching one pauses the run, saying which. --review: after
          a task's checks pass, a reviewer on another model reads its change and may
          send it back with issues (twice at most); it never approves, and a
          disagreement left over goes to a person. --leader provider/model (default
          AGENT_LEADER): that model leads the run: it plans it, gives each task to a
          provider and model, and audits every task (approves it, or sends it back with
          what to fix, and leaves suggestions for the tasks after it); it may be of a
          provider outside the team. --team codex/gpt-6-sol,lmstudio/qwen/qwen4-35b-a3b
          (default AGENT_TEAM): the providers and models that take the tasks, apart
          from the leader; a provider named alone uses any of its models. How many
          tasks there are is the leader's plan; --workers is how many work at once.
          --permissions ask|auto|skip: how
          the workers' calls that would ask are decided (default AGENT_PERMISSIONS, ask).
          --unattended: nobody watches: the plan runs without asking, permissions are
          skipped, the run goes on in extended mode (replans, retries, merges when its
          checks pass) until it ends. What is never allowed stays so.
  runs [id]  The project's runs, or one run's report.
  resume <id>  Go on with a paused or waiting run (the same limit flags, higher, let a
          run paused by one go on).
  run "<request>" --background  Plan it here, then a detached process runs it: this terminal
          may close. A desktop notification says when it ends or needs a person.
  pause <id> | cancel <id>  Ask the process running a run (here or in the background) to
          pause (finish what runs) or cancel it. After a reboot, an interrupted background
          run is resumed when grafeno-agent next starts.
  replan <id> [--yes]  New tasks in place of what failed in a run, and what depends on it,
          from the planner, checked by code; completed work is kept. Shown first;
          then the run goes on. In --mode extended a run replans on its own (at most
          twice).
  decide <id> [<task> --approve | --retry | --fail] [--note "…"]  What waits for a person in
          a run, or decide one task: approve merges its work as it is (its checks passed),
          retry sends it back with the note, fail lets replan take it. Then resume.
  resume --compact  Print where the project's work stands, compact, for a new session:
          the latest checkpoint and a few related memories, within budgets. Only reads
          memory, calls no model. --task <name> (a task's checkpoints instead of the
          project's), --project <name>, --budget N (checkpoint tokens, default 500),
          --memory-budget N (default 500), --max-memories N (default 5), --json.
          --level 0 (the checkpoint alone), 1 (and related memories: the default),
          2 --query "<topic>" (memories about something specific). Measures go to
          stderr. Meant for a Claude Code SessionStart hook.
  router [--import] [--compare] [--decisions <run>]  What the router has learned: each kind of task and complexity, each
          provider, model and effort, how often it succeeded cleanly (with its 95%
          interval), cost and time, and whether the sample is big enough to count.
          --import first reads the runs already kept for every project. --compare
          replays the recorded tasks in order and says where the learned router would
          have chosen differently from what ran, with estimated savings and risk. It also
          shows what each model was seen to do (attempts judged by code, environment
          failures apart, the share of a window each takes), how well the router knows its
          arms, and whether deep models take too much of the work that is not hard.
          --decisions <run> prints each routing decision of a run: its candidates, the
          evidence and expected cost of each, and why the others were left out.`;

/** Days between upkeeps before the chat suggests one. */
const UPKEEP_EVERY_DAYS = 7;

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  return pkg.version;
}

/** The value after a flag: `--grafeno-url http://…`. */
function flag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

/**
 * Sets up the settings. `--include-grafeno` installs and starts Grafeno with
 * the agent; `--grafeno-url <url> [--key <key>]` uses a server the user has.
 * Without either, it writes the settings file to fill in (running
 * `grafeno-agent` in a terminal asks the same, with a guide).
 */
async function init(argv: readonly string[]): Promise<number> {
  const path = settingsPath();
  if (argv.includes("--include-grafeno")) {
    initSettings(path);
    const services = realServices(version());
    let shown = -1;
    const message = await services.includeGrafeno((done, total) => {
      const tenth = Math.floor((done / total) * 10);
      if (tenth > shown) {
        shown = tenth;
        process.stdout.write(`${String(tenth * 10)}% `);
      }
    });
    console.log(`\n${message}`);
    return 0;
  }
  const url = flag(argv, "--grafeno-url");
  if (url !== undefined) {
    initSettings(path);
    const key = flag(argv, "--key");
    const message = await realServices(version()).connectGrafeno({
      url,
      namespace: flag(argv, "--namespace") ?? process.env.GRAFENO_NAMESPACE ?? "grafeno-agent",
      ...(key === undefined ? {} : { key }),
    });
    console.log(message);
    return 0;
  }
  if (!initSettings(path)) {
    console.log(`The settings file is already there: ${path}`);
    return 0;
  }
  console.log(`Wrote ${path}\n`);
  console.log("Choose where the agent keeps its memory:\n");
  console.log("  grafeno-agent init --include-grafeno");
  console.log("      Include Grafeno: it is downloaded and runs on this computer.\n");
  console.log("  grafeno-agent init --grafeno-url http://127.0.0.1:7810 --key <key>");
  console.log("      A Grafeno server you already have. Its administrator makes the key:");
  console.log(
    "      grafeno keys create grafeno-agent --grant grafeno-agent:write --config <grafeno.toml>\n",
  );
  console.log("Or just run `grafeno-agent` in a terminal: it guides you through both.");
  return 0;
}

async function check(): Promise<number> {
  const config = await prepareGrafeno(loadConfig());
  const file = settingsPath();
  console.log(`settings:  ${file}${existsSync(file) ? "" : " (not there: grafeno-agent init)"}`);
  {
    const { searchSettings } = await import("./tools/search.js");
    const search = searchSettings();
    console.log(
      `search:    ${search ? search.service : "none (web_search needs BRAVE_SEARCH_API_KEY, TAVILY_API_KEY or SEARXNG_URL)"}`,
    );
  }
  console.log(describeConfig(config));
  const report = await checkGrafeno(config);
  console.log(
    `\nGrafeno ${report.serverVersion} answers; the key works in "${report.namespace}" ` +
      `(${String(report.tools.length)} memory tools).`,
  );
  console.log(
    report.identity
      ? `The agent is "${report.identity.name}" (its key's name, recorded on what it writes)` +
          `${report.identity.ownOnly ? "; it may change only what it recorded" : ""}.`
      : "Grafeno did not say the key's name: the agent works as one, without a name of its own.",
  );
  return 0;
}

/** The memory session of a command, as the settings and the start-up check say. */
async function startMemory(
  config: Config,
  identity: AgentIdentity | undefined,
  embedder?: Embedder,
): Promise<{ memory: MemorySession; vault: Vault; project: Project }> {
  const vault = grafenoVault(config);
  const project = detectProject(process.cwd(), config.project);
  const memory = await MemorySession.start({
    vault,
    project,
    palace: config.palace,
    knownSecrets: [config.agentKey],
    ...(identity ? { agent: identity } : {}),
    ...(embedder ? { embedder } : {}),
  });
  return { memory, vault, project };
}

async function chat(plain: boolean): Promise<number> {
  // In a terminal, the full interface; piped or with --plain, line by line.
  if (!plain && process.stdin.isTTY && process.stdout.isTTY) {
    // Colors are decided when the interface's libraries load: NO_COLOR first.
    applyNoColor(process.env);
    const { runTui } = await import("./tui/run.js");
    await runTui(realServices(version()));
    return 0;
  }
  const config = await prepareGrafeno(loadConfig());
  const { identity } = await checkGrafeno(config);
  const embedder = await embedderFor(config.embedder);
  const { memory, project } = await startMemory(config, identity, embedder);
  const memoryTools = await memory.tools();
  const last = await memory.lastUpkeep();
  if (!last || Date.now() - last.getTime() > UPKEEP_EVERY_DAYS * 86_400_000) {
    const when = last ? `last ran ${last.toISOString().slice(0, 10)}` : "has not run yet";
    console.log(`Memory upkeep ${when}: run \`grafeno-agent upkeep\`.`);
  }
  console.log(
    `Project: ${project.name} (memory: palace "${memory.palace}" in namespace "${config.namespace}"` +
      `${identity ? `; agent "${identity.name}"` : ""})`,
  );

  const model = createModel(config.model, {
    ...(config.claudeModel === undefined ? {} : { claudeModel: config.claudeModel }),
  });
  const workspace = new Workspace(project.path ?? process.cwd());
  const ownTools = projectTools(workspace, {
    hiddenEnv: ["GRAFENO_AGENT_KEY", ...PROVIDER_SECRET_ENV],
  });
  const system = `${memory.systemPrompt(SYSTEM_PROMPT)}\n\n${toolsPrompt(workspace)}`;
  let language: string | undefined;
  await runChat({
    input: process.stdin,
    output: process.stdout,
    endOfSession: memory.endOfSession(),
    makeAgent: (approve) =>
      new Agent({
        model,
        system,
        // AGENT_PERMISSIONS decides first; what it leaves to the user is asked here.
        limits: { maxSteps: CHAT_STEPS, continueRounds: CHAT_CONTINUE_ROUNDS },
        onUsage: (usage, used) => {
          recordUsage(
            {
              provider: config.model,
              model: used ?? config.claudeModel,
              project: workspace.root,
              source: "chat",
            },
            usage,
          );
        },
        tools: new ToolRegistry(
          [...ownTools, ...memoryTools],
          async (call, tool, decision) => {
            const decided = decide(settingsPermissionMode(), tool, call.input, decision);
            if (decided.verdict !== "ask") return decided.verdict === "allow";
            return approve(call, tool, { ...decision, reason: decided.reason });
          },
          {
            redact: [config.agentKey],
          },
        ),
        prepare: async (message) => {
          if (message !== memory.endOfSession()) language = detectLanguage(message) ?? language;
          return withLanguage(await memory.beforeTurn(message), message, language);
        },
      }),
  });
  return 0;
}

async function runUpkeep(apply: boolean): Promise<number> {
  const config = await prepareGrafeno(loadConfig());
  const { identity } = await checkGrafeno(config);
  const { memory, vault, project } = await startMemory(config, identity);
  const report = await upkeep({ vault, palace: memory.palace, projectId: memory.projectId, apply });
  const mode = apply ? "" : " (report only; --apply carries out the safe fixes)";
  console.log(`Memory upkeep for ${project.name}${mode}:\n`);
  console.log(describeUpkeep(report));
  await memory.markUpkeep();
  return 0;
}

/** The run settings from the command line: --mode, --workers, --light. */
function runSettings(argv: readonly string[]): OrchestrateSettings {
  const mode = flag(argv, "--mode");
  if (mode !== undefined && !(AUTONOMY as readonly string[]).includes(mode)) {
    throw new Error(`--mode must be one of ${AUTONOMY.join(", ")}`);
  }
  const workers = Number(flag(argv, "--workers") ?? "3");
  const positive = (name: string, scale = 1): number | undefined => {
    const raw = flag(argv, name);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} takes a number above 0`);
    return Math.round(value * scale);
  };
  const tokens = positive("--max-tokens");
  const workMs = positive("--max-work", 60_000);
  const retries = positive("--max-retries");
  const limits = {
    ...(tokens === undefined ? {} : { tokens }),
    ...(workMs === undefined ? {} : { workMs }),
    ...(retries === undefined ? {} : { retries }),
  };
  return {
    ...(Object.keys(limits).length > 0 ? { limits } : {}),
    ...(argv.includes("--review") ? { review: true } : {}),
    ...(flag(argv, "--leader") === undefined ? {} : { leader: flag(argv, "--leader") ?? "" }),
    ...(flag(argv, "--team") === undefined ? {} : { team: checkedTeam(flag(argv, "--team")) }),
    ...(mode === undefined ? {} : { mode: mode as Autonomy }),
    workers: Number.isFinite(workers) && workers >= 1 ? Math.floor(workers) : 3,
    light: argv.includes("--light"),
    ...(flag(argv, "--provider-for") === undefined
      ? {}
      : { providerFor: providerForKinds(flag(argv, "--provider-for"), TASK_KINDS) }),
    ...(flag(argv, "--providers") === undefined
      ? {}
      : {
          providers: providerIds(flag(argv, "--providers")).map((id) =>
            (KNOWN_PROVIDERS[id] as () => Provider)(),
          ),
          ...(isAuto(flag(argv, "--providers")) ? { auto: true } : {}),
        }),
  };
}

/** A team from the command line, read now so a wrong one is said before planning. */
function checkedTeam(value: string | undefined): string {
  const team = readTeam(value);
  if (!team) throw new Error("--team takes provider/model entries, comma-separated");
  return teamSetting(team);
}

/** Asks a yes/no question on the terminal; no when there is no terminal. */
async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await lines.question(`${question} [y/N] `);
    return /^(y|yes|s|si|sí)$/i.test(answer.trim());
  } finally {
    lines.close();
  }
}

/** Runs a run to where it stops, printing what happens. */
async function drive(
  orchestrator: Orchestrator,
  runId: string,
  yes = false,
  background = false,
): Promise<number> {
  // A task that fails for good is replanned (phase D3): on its own in the
  // extended mode, else after asking (or with --yes). In the background
  // there is no one to ask: only the extended mode replans.
  const state = await orchestrator.runWithReplans(
    runId,
    async (proposal) => {
      if (background) return false;
      console.log("");
      for (const line of describeReplan(proposal)) console.log(line);
      return yes || (await confirm("\nReplan what failed this way?"));
    },
    (proposal) => {
      console.log(`\nReplanned: ${proposal.replaced.join(", ")} replaced. Going on.`);
    },
  );
  console.log("");
  for (const line of describeReport(orchestrator.report(runId))) console.log(line);
  const delivery = state === "completed" ? orchestrator.delivery(runId) : undefined;
  if (delivery) {
    // Phase D6 (extended): the work went, or tried to go, into the user's branch.
    for (const line of describeDelivery(delivery, orchestrator.integrationBranch(runId)))
      console.log(line);
  }
  if (state === "completed" && (!delivery || !["merged", "already"].includes(delivery.status))) {
    const branch = orchestrator.integrationBranch(runId);
    console.log(
      `\nThe work is on the branch ${branch}. Look at it, then merge it when you are ready:`,
    );
    console.log(`  git diff HEAD...${branch}`);
    console.log(`  git merge ${branch}`);
  } else if (state === "paused" || state === "waiting") {
    console.log(`\nThe run is ${state}. Go on with: grafeno-agent resume ${runId}`);
  } else if (state === "failed") {
    console.log(`\nThe run failed. Replan what failed with: grafeno-agent replan ${runId}`);
  }
  if (background) {
    // Phase D4: a background run tells the person when it ends or needs them.
    const { notify } = await import("./orchestrator/supervisor.js");
    const needs =
      state === "waiting"
        ? "it needs a person"
        : state === "paused"
          ? "it is paused"
          : state === "failed"
            ? "it failed"
            : state;
    await notify("Grafeno Agent", `Run ${runId}: ${needs}. grafeno-agent runs ${runId}`);
  }
  orchestrator.close();
  return state === "completed" ? 0 : 1;
}

function printChanges(): Pick<OrchestratorOptions, "onChange"> {
  return {
    onChange: (change) => {
      if (change.type === "task") {
        console.log(
          `  ${change.task.padEnd(22)} ${change.state}${change.reason ? `  ${change.reason.split("\n", 1)[0] ?? ""}` : ""}`,
        );
      }
    },
  };
}

async function orchestrateCommand(argv: readonly string[]): Promise<number> {
  const request = argv
    .filter(
      (arg, i) =>
        !arg.startsWith("--") &&
        ![
          "--mode",
          "--permissions",
          "--workers",
          "--providers",
          "--provider-for",
          "--max-tokens",
          "--max-work",
          "--max-retries",
        ].includes(argv[i - 1] ?? ""),
    )
    .join(" ")
    .trim();
  if (request === "") {
    console.error(
      'Say what to do: grafeno-agent run "build the orders API with tests" [--mode controlled] [--workers 3] [--light] [--yes]',
    );
    return 2;
  }
  // Unattended: nobody watches; the plan runs, permissions are skipped, the run goes on alone.
  const unattended = argv.includes("--unattended");
  const asked = flag(argv, "--permissions");
  if (asked !== undefined && !isPermissionMode(asked)) {
    console.error(`--permissions is one of ${PERMISSION_MODES.join(", ")}: ${asked}`);
    return 2;
  }
  const permissions: PermissionMode = unattended
    ? "skip"
    : asked !== undefined && isPermissionMode(asked)
      ? asked
      : settingsPermissionMode();
  const settings = {
    ...runSettings(argv),
    ...(unattended && flag(argv, "--mode") === undefined ? { mode: "extended" as const } : {}),
  };
  if (unattended) {
    console.log(
      "Unattended: the plan runs without asking, workers' calls run without asking (what is never allowed stays so), and the run merges when its checks pass.",
    );
  }
  const orchestrator = await createOrchestrator(settings, {
    ...printChanges(),
    onDelivered: ({ lines }) => {
      for (const line of lines) console.log(`  ${line.trim()}`);
    },
    onNote: (note) => {
      if (note.kind === "progress") {
        console.log(`  ${note.task} → orchestrator: ${note.report.summary}`);
      } else {
        const { request, decision } = note;
        console.log(
          `  ${request.from} asks for ${request.kind === "rerun" ? `a rerun of ${request.task ?? request.from}` : "a new task"}: ${decision.accept ? `accepted as ${decision.added?.id ?? "?"}` : "rejected"} (${decision.reason})`,
        );
      }
    },
    permissions,
    ask: async (question) =>
      unattended ||
      confirm(
        `\n  ? ${question.worker ?? "The run"} wants to ${question.action} (${question.reason}). Allow it?`,
      ),
  });
  console.log("Planning…");
  const planned = await orchestrator.plan(request);
  for (const line of describePlan(planned)) console.log(line);
  if (!argv.includes("--yes") && !unattended && !(await confirm("\nRun this plan?"))) {
    console.log("Not run.");
    orchestrator.close();
    return 0;
  }
  const { run, uncommitted } = await orchestrator.start(request, planned);
  console.log(orchestrator.describeWork(run.id));
  if (argv.includes("--background")) {
    // Phase D4: a detached process owns the run; this terminal may close.
    orchestrator.close();
    const { startBackground } = await import("./orchestrator/supervisor.js");
    const { dataDir } = await import("./orchestrator/orchestrator.js");
    const { log } = startBackground(run.id, {
      cwd: process.cwd(),
      dataDir: dataDir(),
      args: settingsArgs(argv),
    });
    console.log(`\nRunning ${run.id} in the background. Its log: ${log}`);
    console.log(
      `  grafeno-agent runs ${run.id}    how it goes\n  grafeno-agent pause ${run.id}   finish what runs, start nothing new\n  grafeno-agent cancel ${run.id}  stop it\n  grafeno-agent resume ${run.id}  go on (add --background to keep it in the background)`,
    );
    return 0;
  }
  if (uncommitted.length > 0) {
    console.log(
      `\nNote: ${String(uncommitted.length)} changed files are not committed; the run starts from your last commit and does not see them.`,
    );
  }
  console.log(
    `\nRun ${run.id} (${settings.mode ?? "controlled"}, up to ${String(settings.workers ?? 3)} workers):`,
  );
  return drive(orchestrator, run.id, argv.includes("--yes"));
}

async function runsCommand(argv: readonly string[]): Promise<number> {
  const orchestrator = await createOrchestrator({});
  const id = argv.find((arg) => !arg.startsWith("--"));
  if (id) {
    for (const line of describeReport(orchestrator.report(id))) console.log(line);
  } else {
    const runs = orchestrator.runs();
    if (runs.length === 0) console.log("No runs in this project yet.");
    const { liveness } = await import("./orchestrator/supervisor.js");
    for (const run of runs) {
      // Phase D4: whether a process works on it now, or it was interrupted.
      const live = liveness(orchestrator.store, run.id);
      const who =
        live.liveness === "running"
          ? `live (pid ${String(live.supervisor?.pid ?? "?")}${live.supervisor?.background ? ", background" : ""})`
          : live.liveness === "interrupted"
            ? "interrupted: grafeno-agent resume to go on"
            : "";
      console.log(
        `${run.id}  ${run.state.padEnd(10)} ${run.created.slice(0, 16).replace("T", " ")}  ${run.request.slice(0, 60)}${who ? `  [${who}]` : ""}`,
      );
    }
  }
  orchestrator.close();
  return 0;
}

async function resumeCommand(argv: readonly string[]): Promise<number> {
  if (argv.includes("--compact")) return compactResumeCommand(argv);
  const id = argv.find((arg) => !arg.startsWith("--"));
  if (!id) {
    console.error("Which run? grafeno-agent runs lists them.");
    return 2;
  }
  const background = argv.includes("--owner=background");
  if (argv.includes("--background")) {
    const { startBackground } = await import("./orchestrator/supervisor.js");
    const { dataDir } = await import("./orchestrator/orchestrator.js");
    const { log } = startBackground(id, {
      cwd: process.cwd(),
      dataDir: dataDir(),
      args: settingsArgs(argv),
    });
    console.log(`Resuming ${id} in the background. Its log: ${log}`);
    return 0;
  }
  const orchestrator = await createOrchestrator(runSettings(argv), {
    ...printChanges(),
    // In the background there is no one at a terminal: what needs a person waits for review.
    ...(background
      ? {
          owner: {
            background: true,
            cwd: process.cwd(),
            args: settingsArgs(argv),
          },
        }
      : {
          ask: async (question: Question) =>
            confirm(
              `\n  ? ${question.worker ?? "The run"} wants to ${question.action} (${question.reason}). Allow it?`,
            ),
        }),
  });
  console.log(`Resuming ${id}${background ? " in the background" : ""}:`);
  return drive(orchestrator, id, argv.includes("--yes"), background);
}

/**
 * Prints the compact resume. It never fails a session it starts: when memory
 * cannot be reached, the text says so and the exit code is still 0.
 */
async function compactResumeCommand(argv: readonly string[]): Promise<number> {
  const number = (name: string) => {
    const value = flag(argv, name);
    if (value === undefined) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  };
  let config: Config;
  try {
    config = loadConfig();
  } catch (error) {
    console.log(
      `## Where the work stands\nGrafeno Agent is not set up (${error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error)}): no checkpoint was loaded.`,
    );
    return 0;
  }
  const task = flag(argv, "--task");
  const project = flag(argv, "--project");
  const agent = flag(argv, "--agent");
  const checkpointBudget = number("--budget");
  const memoryBudget = number("--memory-budget");
  const level = number("--level");
  const query = flag(argv, "--query");
  // Level 0: the checkpoint alone, no memories looked up.
  const maxMemories = level === 0 ? 0 : number("--max-memories");
  const resumed = await resumeCompact(config, {
    ...(task === undefined ? {} : { task }),
    ...(project === undefined ? {} : { project }),
    ...(agent === undefined ? {} : { agent }),
    ...(checkpointBudget === undefined ? {} : { checkpointBudget }),
    ...(memoryBudget === undefined ? {} : { memoryBudget }),
    ...(maxMemories === undefined ? {} : { maxMemories }),
    ...(query === undefined ? {} : { query }),
  });
  if (argv.includes("--json")) console.log(JSON.stringify(resumed, null, 2));
  else console.log(resumed.text);
  console.error(describeResumeStats(resumed));
  return 0;
}

/** What the router learned so far, from the metrics of every project. */
async function routerCommand(argv: readonly string[]): Promise<number> {
  const { dataDir } = await import("./orchestrator/orchestrator.js");
  const { importRuns, MetricsStore } = await import("./orchestrator/metrics.js");
  const { computeStats, describeStats } = await import("./orchestrator/stats.js");
  const { join } = await import("node:path");
  const metrics = new MetricsStore(join(dataDir(), "metrics.db"));
  try {
    if (argv.includes("--import")) {
      console.log(`Imported ${String(importRuns(dataDir(), metrics))} runs.\n`);
    }
    const attempts = metrics.attempts();
    const outcomes = metrics.outcomes();
    for (const line of describeStats(computeStats(attempts, outcomes), attempts.length)) {
      console.log(line);
    }
    const { computeEvidence } = await import("./orchestrator/capability.js");
    const { describeEvidence, describeQuality, learningQuality } =
      await import("./orchestrator/capability-report.js");
    console.log("");
    for (const line of describeEvidence(computeEvidence(attempts))) console.log(line);
    console.log("");
    for (const line of describeQuality(learningQuality(attempts))) console.log(line);
    const { describeRouting, describeDecisionsSummary } =
      await import("./orchestrator/routing-report.js");
    console.log("");
    for (const line of describeRouting(attempts)) console.log(line);
    const decisionsOf = flag(argv, "--decisions");
    if (decisionsOf !== undefined) {
      // Each choice of a run, with its candidates and why the others were left out.
      const { runStoreFile } = await import("./orchestrator/orchestrator.js");
      const { SqliteStore } = await import("./orchestrator/store.js");
      const { describeDecision } = await import("./orchestrator/sufficient.js");
      const project = detectProject(process.cwd(), process.env.AGENT_PROJECT);
      const store = new SqliteStore(runStoreFile(dataDir(), project.name));
      try {
        const events = store.events(decisionsOf).filter((e) => e.kind === "route_decision");
        console.log(
          events.length === 0
            ? `\nNo routing decision is recorded for ${decisionsOf}.`
            : `\nRouting decisions of ${decisionsOf}:`,
        );
        for (const event of events) {
          const attempt = typeof event.data.attempt === "number" ? event.data.attempt : 1;
          console.log(
            `\n${event.taskId ?? "?"} · attempt ${String(attempt)}${event.data.applied === true ? "" : " (shadow: recorded, not used)"}`,
          );
          for (const line of describeDecision(event.data as never)) console.log(`  ${line}`);
        }
        if (events.length > 0) {
          console.log("");
          for (const line of describeDecisionsSummary(events.map((e) => e.data as never))) {
            console.log(line);
          }
        }
      } finally {
        store.close();
      }
    }
    if (argv.includes("--compare")) {
      const { compareFixedLearned, describeComparison } = await import("./orchestrator/compare.js");
      console.log("");
      for (const line of describeComparison(compareFixedLearned(attempts, outcomes))) {
        console.log(line);
      }
    }
  } finally {
    metrics.close();
  }
  return 0;
}

/** The run settings on a command line, to give a background process the same ones. */
function settingsArgs(argv: readonly string[]): string[] {
  const out: string[] = [];
  const valued = [
    "--mode",
    "--workers",
    "--providers",
    "--provider-for",
    "--max-tokens",
    "--max-work",
    "--max-retries",
    "--leader",
    "--team",
  ];
  for (const [i, arg] of argv.entries()) {
    if (valued.includes(arg) && argv[i + 1] !== undefined) out.push(arg, argv[i + 1] ?? "");
    if (arg === "--light" || arg === "--review") out.push(arg);
  }
  return out;
}

/** Sends a run's owner an order (phase D4): pause or cancel, from any terminal. */
async function controlCommand(
  control: "pause" | "cancel",
  argv: readonly string[],
): Promise<number> {
  const id = argv.find((arg) => !arg.startsWith("--"));
  if (!id) {
    console.error("Which run? grafeno-agent runs lists them.");
    return 2;
  }
  const { dataDir, runStoreFile } = await import("./orchestrator/orchestrator.js");
  const { SqliteStore } = await import("./orchestrator/store.js");
  const { controlRun } = await import("./orchestrator/control.js");
  const project = detectProject(process.cwd(), process.env.AGENT_PROJECT);
  const store = new SqliteStore(runStoreFile(dataDir(), project.name));
  try {
    const outcome = controlRun(store, id, control);
    if (outcome.status === "unknown") {
      console.error(`No run ${id} in ${project.name}. grafeno-agent runs lists them.`);
      return 1;
    }
    console.log(outcome.message);
    return 0;
  } finally {
    store.close();
  }
}

/**
 * Phase D4: background runs interrupted by a reboot (or a crash) are resumed
 * the same way, in their own folder, when Grafeno Agent next starts.
 */
async function resumeInterrupted(): Promise<void> {
  const { dataDir } = await import("./orchestrator/orchestrator.js");
  const { interruptedRuns, startBackground } = await import("./orchestrator/supervisor.js");
  const { SqliteStore } = await import("./orchestrator/store.js");
  for (const run of interruptedRuns(dataDir())) {
    if (!run.supervisor.cwd) continue;
    const { log, pid } = startBackground(run.runId, {
      cwd: run.supervisor.cwd,
      dataDir: dataDir(),
      ...(run.supervisor.args ? { args: run.supervisor.args } : {}),
    });
    // Seen as live at once, so another start does not resume it twice.
    const store = new SqliteStore(run.file);
    try {
      store.supervise(run.runId, { pid, background: true });
    } finally {
      store.close();
    }
    console.error(`Resumed ${run.runId} in the background: its process had stopped. Log: ${log}`);
  }
}

/**
 * A person decides a task a run left in review: approve (its work is merged
 * as it is), retry (sent back, with a note for the worker) or fail it.
 * Without a decision, it lists what waits. The run goes on with `resume`.
 */
async function decideCommand(argv: readonly string[]): Promise<number> {
  const [id, taskId] = positionals(argv, ["--note"]);
  if (!id) {
    console.error("Which run? grafeno-agent runs lists them.");
    return 2;
  }
  const verdicts = (["approve", "retry", "fail"] as const).filter((v) => argv.includes(`--${v}`));
  if (verdicts.length > 1) {
    console.error("One decision at a time: --approve, --retry or --fail.");
    return 2;
  }
  const { liveness } = await import("./orchestrator/supervisor.js");
  const orchestrator = await createOrchestrator({});
  try {
    const run = orchestrator.store.run(id);
    if (!run) {
      console.error(`No run ${id} here. grafeno-agent runs lists them.`);
      return 1;
    }
    const waiting = orchestrator.store.tasks(id).filter((t) => t.state === "review");
    const verdict = verdicts[0];
    if (!taskId || !verdict) {
      if (waiting.length === 0) {
        console.log(`No task of ${id} waits for a person.`);
        return taskId || verdict ? 1 : 0;
      }
      console.log(`Waiting for a person in ${id}:`);
      for (const task of waiting) {
        console.log(`\n  ${task.id}  ${task.spec.title}\n    ${task.reason ?? ""}`);
      }
      console.log(
        `\n  grafeno-agent decide ${id} <task> --approve | --retry [--note "…"] | --fail [--note "…"]`,
      );
      return taskId || verdict ? 2 : 0;
    }
    if (liveness(orchestrator.store, id).liveness === "running") {
      console.error(`A process runs ${id} now: pause it first (grafeno-agent pause ${id}).`);
      return 1;
    }
    const note = flag(argv, "--note");
    const decided = await orchestrator.decide(id, taskId, {
      verdict,
      ...(note === undefined ? {} : { note }),
    });
    if (!decided.ok) {
      console.error(decided.reason);
      return 1;
    }
    const what =
      decided.state === "completed"
        ? `approved${decided.merged ? `; merged ${decided.merged.join(", ")}` : ""}`
        : decided.state === "ready"
          ? "sent back: it runs again when the run goes on"
          : "failed: grafeno-agent replan can take it";
    console.log(`${taskId}: ${what}.`);
    const left = waiting.length - 1;
    console.log(
      left > 0
        ? `${String(left)} more task${left === 1 ? "" : "s"} wait for a person: grafeno-agent decide ${id}`
        : `Go on with the run: grafeno-agent resume ${id}`,
    );
    return 0;
  } finally {
    orchestrator.close();
  }
}

/** Arguments that are not flags, nor the values of `valued` flags. */
function positionals(argv: readonly string[], valued: readonly string[]): string[] {
  return argv.filter((arg, i) => !arg.startsWith("--") && !valued.includes(argv[i - 1] ?? ""));
}

/** Replans what failed in a run (phase D3), after showing it, then goes on with the run. */
async function replanCommand(argv: readonly string[]): Promise<number> {
  const id = argv.find((arg) => !arg.startsWith("--"));
  if (!id) {
    console.error("Which run? grafeno-agent runs lists them.");
    return 2;
  }
  const orchestrator = await createOrchestrator(runSettings(argv), {
    ...printChanges(),
    ask: async (question) =>
      confirm(
        `\n  ? ${question.worker ?? "The run"} wants to ${question.action} (${question.reason}). Allow it?`,
      ),
  });
  console.log(`Replanning what failed in ${id}…`);
  let proposal;
  try {
    proposal = await orchestrator.proposeReplan(id);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    orchestrator.close();
    return 1;
  }
  for (const line of describeReplan(proposal)) console.log(line);
  if (!argv.includes("--yes") && !(await confirm("\nReplan what failed this way?"))) {
    orchestrator.close();
    return 1;
  }
  orchestrator.applyReplan(proposal);
  return drive(orchestrator, id, argv.includes("--yes"));
}

/** `login gemini|openrouter` / `logout …`: a provider's key, checked, kept in the system's secure store. */
async function loginCommand(command: "login" | "logout", args: readonly string[]): Promise<number> {
  const which = args[0];
  const { apiKeySpec, API_KEY_SPECS } = await import("./providers/api-key.js");
  const keySpec = which === undefined ? undefined : apiKeySpec(which);
  if (which !== "gemini" && which !== "openrouter" && which !== "claude-api" && !keySpec) {
    console.error(
      `Connections by key sign in here: login claude-api, gemini, openrouter, ${API_KEY_SPECS.map((s) => s.id).join(", ")}. CLIs sign in with their own programs (claude login, codex login, copilot /login, qwen /auth, kimi /login, vibe).`,
    );
    return 2;
  }
  const {
    claudeApiLogin,
    claudeApiLogout,
    geminiLogin,
    geminiLogout,
    openRouterLogin,
    openRouterLogout,
  } = await import("./app/login.js");
  const { geminiStore } = await import("./providers/gemini.js");
  const { autoMembers } = await import("./providers/index.js");
  const { updateSettings } = await import("./settings-file.js");
  const io = {
    ask: (question: string, options: { hidden?: boolean } = {}) => askLine(question, options),
    say: (line: string) => {
      console.log(line);
    },
  };
  const options = {
    io,
    // The same secure store for every key (DPAPI, Secret Service, Keychain).
    store: geminiStore(),
    saveSettings: (v: Record<string, string>) => {
      updateSettings(v);
    },
    autoMembers: autoMembers(),
  };
  if (which === "openrouter") {
    return command === "login" ? openRouterLogin(options) : openRouterLogout(options);
  }
  if (keySpec) {
    const { keyLogin, keyLogout } = await import("./app/login.js");
    const { providerEnabled } = await import("./providers/profiles.js");
    if (command === "logout") return keyLogout(keySpec, options);
    return keyLogin(keySpec, {
      ...options,
      allowedBilling: (process.env.AGENT_ALLOW_BILLING ?? "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean),
      enabled: providerEnabled(keySpec.id),
    });
  }
  if (which === "claude-api") {
    if (command === "logout") return claudeApiLogout(options);
    const { defaultClientSdk } = await import("./providers/claude-api.js");
    let client: Awaited<ReturnType<ReturnType<typeof defaultClientSdk>>>;
    try {
      client = await defaultClientSdk(process.env)();
    } catch {
      console.error(
        "The Claude Agent SDK is not installed yet: grafeno-agent providers install claude-api",
      );
      return 1;
    }
    return claudeApiLogin({
      ...options,
      listModels: (key) => client.listModels(key),
      allowedBilling: (process.env.AGENT_ALLOW_BILLING ?? "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean),
    });
  }
  return command === "login" ? geminiLogin(options) : geminiLogout(options);
}

/** Reads a line from the terminal; `hidden`: what is typed is not echoed. */
async function askLine(question: string, options: { hidden?: boolean } = {}): Promise<string> {
  if (!process.stdin.isTTY) throw new Error("This needs a terminal.");
  const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (options.hidden) {
    // Echo nothing of what is typed (a key), only the question.
    const output = lines as unknown as { _writeToOutput?: (text: string) => void };
    output._writeToOutput = (text: string) => {
      if (text.includes(question)) process.stdout.write(question);
    };
  }
  try {
    return await lines.question(question);
  } finally {
    if (options.hidden) process.stdout.write("\n");
    lines.close();
  }
}

async function main(argv: readonly string[]): Promise<number> {
  // Real environment variables win over the settings file. Run from the
  // source (development), ./.env is read too; installed, never.
  loadSettings({ fromSource: import.meta.url.endsWith(".ts") });

  const command = argv[0] ?? "chat";
  // Phase D4: interrupted background runs go on (not from a background process itself).
  if (
    !argv.includes("--owner=background") &&
    !["help", "--help", "-h", "version", "--version", "-v"].includes(command)
  ) {
    await resumeInterrupted().catch(() => undefined);
  }
  switch (command) {
    case "chat":
      return chat(argv.includes("--plain"));
    case "check":
      return check();
    case "init":
      return init(argv.slice(1));
    case "version":
    case "--version":
    case "-v":
      console.log(version());
      return 0;
    case "upkeep":
      return runUpkeep(argv.includes("--apply"));
    case "run":
      return orchestrateCommand(argv.slice(1));
    case "runs":
      return runsCommand(argv.slice(1));
    case "resume":
      return resumeCommand(argv.slice(1));
    case "router":
      return routerCommand(argv.slice(1));
    case "replan":
      return replanCommand(argv.slice(1));
    case "decide":
      return decideCommand(argv.slice(1));
    case "pause":
      return controlCommand("pause", argv.slice(1));
    case "cancel":
      return controlCommand("cancel", argv.slice(1));
    case "mcp": {
      const { mcpCommand } = await import("./app/mcp-command.js");
      return mcpCommand(argv.slice(1), {
        say: (line) => {
          console.log(line);
        },
      });
    }
    case "sessions": {
      const { SessionStore } = await import("./sessions/store.js");
      const project = detectProject(process.cwd(), process.env.AGENT_PROJECT);
      const store = new SessionStore();
      const sub = argv[1] ?? "list";
      if (sub === "list" || sub === "ls") {
        const list = store.list(project.name);
        if (list.length === 0) console.log(`No conversations of ${project.name} yet.`);
        for (const c of list) {
          console.log(`  ${c.id}  ${c.updated.slice(0, 16).replace("T", " ")}  ${c.title}`);
        }
        return 0;
      }
      if (sub === "delete" || sub === "rm") {
        const id = argv[2] ?? "";
        const found = store.load(project.name, id);
        if (!found) {
          console.error(
            `No conversation ${id} in ${project.name}: grafeno-agent sessions lists them.`,
          );
          return 1;
        }
        if (!argv.includes("--yes") && !(await confirm(`Delete “${found.title}” for good?`))) {
          console.log("Kept.");
          return 0;
        }
        store.remove(project.name, id);
        console.log(`Deleted ${id}. What the agent stored in its memory stays.`);
        return 0;
      }
      console.log(
        "grafeno-agent sessions                    the project's conversations\ngrafeno-agent sessions delete <id> [--yes]  delete one for good",
      );
      return 2;
    }
    case "projects": {
      const { addProject, loadProjects, projectFootprint } = await import("./projects.js");
      const sub = argv[1] ?? "list";
      if (sub === "list" || sub === "ls") {
        const projects = loadProjects();
        if (projects.length === 0) console.log("No projects yet: grafeno-agent projects add .");
        for (const p of projects) console.log(`  ${p.name.padEnd(24)} ${p.path}  (${p.namespace})`);
        return 0;
      }
      if (sub === "add" || sub === "new") {
        const folder = argv[2];
        if (!folder) {
          console.error("Which folder? grafeno-agent projects add <folder> [--name <name>]");
          return 2;
        }
        // An earlier project of this name or folder left conversations, runs
        // or memory behind: go on with them, or start afresh (as the web asks).
        const { leftoversOf, clearLeftoversEverywhere } = await import("./app/project-delete.js");
        const left = leftoversOf(folder, flag(argv, "--name"));
        if (left && (left.sessions > 0 || left.runs)) {
          const what = `${String(left.sessions)} conversation(s)${left.runs ? " and its runs" : ""}, with its memory`;
          const fresh = argv.includes("--fresh")
            ? true
            : argv.includes("--keep")
              ? false
              : await confirm(
                  `An earlier project "${left.name}" left ${what}. Start afresh, deleting them? (no: go on with them)`,
                );
          if (fresh) {
            try {
              await clearLeftoversEverywhere(left);
              console.log(`Deleted what "${left.name}" left.`);
            } catch (error) {
              console.error(
                `Could not delete what it left: ${error instanceof Error ? error.message : String(error)}`,
              );
              return 1;
            }
          } else {
            console.log(`Going on with ${what}.`);
          }
        }
        const entry = addProject(folder, flag(argv, "--name"), { create: sub === "new" });
        console.log(
          `Project ${entry.name}: ${entry.path}. Open a session in it: cd there, then grafeno-agent.`,
        );
        return 0;
      }
      if (sub === "folders") {
        const { setProjectFolders } = await import("./projects.js");
        const name = argv[2] ?? "";
        const project = loadProjects().find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (!project) {
          console.error(
            `No project is named ${name}: grafeno-agent projects folders <name> [folder...]`,
          );
          return 2;
        }
        const folders = argv.slice(3);
        if (folders.length === 0) {
          const now = project.folders ?? [];
          console.log(
            now.length === 0
              ? `${project.name} works only in ${project.path}.`
              : `${project.name} works in ${project.path}, and also:\n${now.map((f) => `  ${f}`).join("\n")}`,
          );
          console.log("Change them: grafeno-agent projects folders <name> <folder>... (or --none)");
          return 0;
        }
        const chosen = folders.includes("--none") ? [] : folders;
        const changed = setProjectFolders(project.name, chosen);
        console.log(
          `${changed.name}: ${changed.folders?.length ? `also ${changed.folders.join(", ")}` : "only its own folder"}.`,
        );
        return 0;
      }
      if (sub === "remove" || sub === "rm" || sub === "delete") {
        const name = argv[2] ?? "";
        const project = loadProjects().find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (!project) {
          console.error(`No project is named ${name}: grafeno-agent projects lists them.`);
          return 1;
        }
        const { deleteProjectEverywhere, describeDeletion } =
          await import("./app/project-delete.js");
        const { sessionsDir } = await import("./sessions/store.js");
        const { dataDir } = await import("./data-dir.js");
        const { sessions, runs } = projectFootprint(project, {
          sessionsDir: sessionsDir(),
          dataDir: dataDir(),
        });
        console.log(
          `Deleting ${project.name} drops its namespace "${project.namespace}" in Grafeno with everything in it, ${String(sessions)} conversation(s)${runs ? " and its runs" : ""}. Its folder ${project.path} stays.`,
        );
        if (!argv.includes("--yes") && !(await confirm("Delete it for good?"))) {
          console.log("Kept.");
          return 0;
        }
        const result = await deleteProjectEverywhere(project.name);
        console.log(describeDeletion(result));
        return typeof result.namespace === "object" ? 1 : 0;
      }
      console.log(
        "grafeno-agent projects                       your projects\ngrafeno-agent projects add <folder> [--name n]  a folder you have\ngrafeno-agent projects new <folder> [--name n]  a new folder, with git\ngrafeno-agent projects remove <name> [--yes]  delete it, its memory too",
      );
      return 2;
    }
    case "plugins": {
      const { pluginsCommand } = await import("./app/plugins-command.js");
      return pluginsCommand(argv.slice(1), {
        say: (line) => {
          console.log(line);
        },
      });
    }
    case "skills": {
      const { skillsCommand } = await import("./app/skills-command.js");
      return skillsCommand(argv.slice(1), {
        cwd: process.cwd(),
        say: (line) => {
          console.log(line);
        },
      });
    }
    case "sandbox": {
      const { sandboxCommand } = await import("./app/sandbox-command.js");
      const { sandboxManager } = await import("./sandbox/manager.js");
      const said = await sandboxCommand(argv.slice(1), sandboxManager());
      console.log(said.title);
      for (const line of said.lines) console.log(line === "" ? "" : `  ${line}`);
      return said.ok ? 0 : 1;
    }
    case "local": {
      const { localCommand } = await import("./app/local-command.js");
      return localCommand(argv.slice(1), {
        say: (line) => {
          console.log(line);
        },
        confirm,
      });
    }
    case "providers": {
      const { providersCommand } = await import("./app/providers-command.js");
      const { updateSettings } = await import("./settings-file.js");
      return providersCommand(argv.slice(1), {
        say: (line) => {
          console.log(line);
        },
        saveSettings: (values) => {
          updateSettings(values);
          for (const [name, value] of Object.entries(values)) process.env[name] = value;
        },
      });
    }
    case "files": {
      // Where the agent keeps what it makes, for this folder's project.
      const { storagePlaces } = await import("./app/storage-places.js");
      const { SessionStore } = await import("./sessions/store.js");
      const { existsSync } = await import("node:fs");
      const project = detectProject(process.cwd(), process.env.AGENT_PROJECT);
      const latest = new SessionStore().list(project.name)[0]?.id ?? "none";
      for (const place of storagePlaces(project.name, latest)) {
        if (place.id === "attachments" && latest === "none") continue;
        console.log(
          `${(place.id === "attachments" ? "Last conversation's files" : place.label).padEnd(26)} ${existsSync(place.path) ? place.path : `${place.path} (nothing yet)`}`,
        );
        console.log(`${" ".repeat(26)} ${place.note}`);
      }
      return 0;
    }
    case "stats": {
      const { statsCommand } = await import("./app/stats-command.js");
      return statsCommand(argv.slice(1), {
        say: (line) => {
          console.log(line);
        },
      });
    }
    case "schedules": {
      const { schedulesCommand } = await import("./app/schedules-command.js");
      const { systemScheduler } = await import("./app/schedule-system.js");
      return schedulesCommand(argv.slice(1), {
        say: (line) => {
          console.log(line);
        },
        system: systemScheduler,
        runDue: async () => {
          const { realWebApi } = await import("./app/web-services.js");
          await realWebApi(version(), { timer: false }).tick();
        },
        runOne: async (id) => {
          const { realWebApi } = await import("./app/web-services.js");
          return realWebApi(version(), { timer: false }).runScheduleNow(id);
        },
      });
    }
    case "web": {
      const { webCommand } = await import("./app/web-command.js");
      const { realWebApi } = await import("./app/web-services.js");
      return webCommand(argv.slice(1), {
        say: (line) => {
          console.log(line);
        },
        version: version(),
        api: () => realWebApi(version()),
      });
    }
    case "login":
    case "logout":
      return loginCommand(command, argv.slice(1));
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return 0;
    default:
      console.error(`Unknown command: ${command}\n\n${USAGE}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof ConfigError) {
      console.error(
        `${error.message}\n\nSettings file: ${settingsPath()} (grafeno-agent init writes one to fill in).`,
      );
    } else if (error instanceof StartupError) {
      console.error(error.message);
    } else {
      console.error(error);
    }
    process.exitCode = 1;
  },
);
