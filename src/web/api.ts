import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { describeCall, type AgentSession } from "../app/session.js";
import { detectProject } from "../memory/project.js";
import type { GraphEngram, MemoryGraph } from "../app/memory-graph.js";
import { isPermissionMode } from "../agent/permissions.js";
import type { LiveCall, StdinWriter } from "../agent/tools.js";
import type { ToolCall } from "../model/index.js";
import { ModelError } from "../model/index.js";
import { controlRun } from "../orchestrator/control.js";
import type { Orchestrator, OrchestratorOptions } from "../orchestrator/orchestrator.js";
import type { Planned } from "../orchestrator/planner.js";
import { AUTONOMY, type Autonomy, type Question } from "../orchestrator/policy.js";
import { describeReplan, type ReplanProposal } from "../orchestrator/replan.js";
import type { Route } from "../orchestrator/router.js";
import { liveness } from "../orchestrator/supervisor.js";
import { describeReport } from "../orchestrator/telemetry.js";
import type { ProjectEntry, ProjectLeftovers } from "../projects.js";
import { isDue, nextOf, type Schedule, type ScheduleStore } from "../schedules.js";
import { summarizeUsage, type UsageEntry } from "../usage-ledger.js";
import type { Extensions } from "../app/extensions.js";
import type { StoragePlace } from "../app/storage-places.js";
import {
  dropAttachments,
  findAttachment,
  MAX_ATTACHMENTS,
  saveAttachment,
  type Attachment,
} from "../attachments.js";
import type { SystemScheduler } from "../app/schedule-system.js";
import type { Provider } from "../providers/types.js";

/**
 * Phase E2: the web interface's API, over the services the command line
 * uses. It shows and asks; it does not decide. A tool call reaches a person
 * only when the session's permission engine says to ask, as in the
 * terminal, and a run asks through the same policy.
 */

/** Something that happened, sent to every browser listening (Server-Sent Events). */
export interface WebEvent {
  readonly id: number;
  readonly type: string;
  readonly data: Record<string, unknown>;
}

/** A question waiting for a person: a tool call of the chat, or an action of a run. */
export interface Approval {
  readonly id: string;
  readonly kind: "tool" | "run";
  readonly action: string;
  readonly reason: string;
  readonly tool?: string;
  readonly worker?: string;
  readonly task?: string;
  readonly run?: string;
  /** The chat turn it belongs to. */
  readonly turn?: string;
  /** What the call will do, as the tool says it (a write's content, a command…). */
  readonly detail?: string;
  readonly asked: string;
}

/** A run's settings from the browser, checked; the rest are the user's own settings. */
export interface WebRunSettings {
  readonly mode?: Autonomy;
  readonly workers?: number;
  readonly review?: boolean;
  readonly leader?: string;
  /** The workers apart from the leader: `provider/model,provider` (AGENT_TEAM's format). */
  readonly team?: string;
  /** Every task on light models at low effort (`run --light`). */
  readonly light?: boolean;
  /** Limits for the whole run (`--max-tokens`, `--max-work`, `--max-retries`): reaching one pauses it. */
  readonly limits?: {
    readonly tokens?: number;
    readonly workMs?: number;
    readonly retries?: number;
  };
}

/** A provider as the browser sees it. */
/** Why a provider cannot answer now. */
export type ProviderProblem =
  "off" | "not-installed" | "signed-out" | "no-subscription" | "quota" | "timeout" | "error";

export interface WebProvider {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  /** Unset until it is checked (`GET /api/providers/:id/status`). */
  readonly ready?: boolean;
  readonly detail?: string;
  /** Why it cannot answer, when it cannot ("quota" may still be ready, its window spent). */
  readonly problem?: ProviderProblem;
  /** Its plan's windows as the provider reports them (as /usage shows them), when it says. */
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

const WORD = /^[\w@./:#~+-]+$/;

/**
 * The command line's arguments for a change asked from the web: only the
 * changes offered there, each value checked (no spaces or shell characters
 * where the command takes a word).
 */
export function extensionArgs(
  kind: string,
  body: Record<string, unknown>,
): { kind: "skills" | "mcp" | "plugins"; args: string[] } | string {
  const str = (key: string) => (typeof body[key] === "string" ? body[key].trim() : "");
  const action = str("action");
  const global = body.global === true ? ["-g"] : [];
  switch (kind) {
    case "skills": {
      if (action === "add") {
        const source = str("source");
        if (!WORD.test(source)) return "Say where from: owner/repo, a URL or a path.";
        const skill = str("skill");
        if (skill !== "" && !WORD.test(skill)) return "A skill's name has no spaces.";
        return { kind, args: ["add", source, ...(skill ? ["--skill", skill] : []), ...global] };
      }
      if (action === "remove" || action === "new") {
        const name = str("name");
        if (!WORD.test(name)) return "Say which skill, by its name.";
        if (action === "remove") return { kind, args: ["remove", name, ...global] };
        return { kind, args: ["new", name, "--description", str("description"), ...global] };
      }
      if (action === "update") return { kind, args: ["update", ...global] };
      return 'Send {"action": "add" | "remove" | "new" | "update", …}.';
    }
    case "mcp": {
      const name = str("name");
      if (action === "check") return { kind, args: ["list"] };
      if (!WORD.test(name)) return "Name the server: letters, digits, - and _.";
      if (action === "remove" || action === "enable" || action === "disable") {
        return { kind, args: [action, name] };
      }
      if (action !== "add")
        return 'Send {"action": "add" | "remove" | "enable" | "disable" | "check", …}.';
      const pairs = (key: string, flag: string) =>
        (Array.isArray(body[key]) ? body[key] : [])
          .filter((v): v is string => typeof v === "string" && /^[A-Za-z_][\w-]*=/.test(v))
          .flatMap((v) => [flag, v]);
      const force = body.force === true ? ["--force"] : [];
      const url = str("url");
      if (url !== "") {
        if (!/^https?:\/\/\S+$/.test(url)) return "The URL starts with http:// or https://.";
        return {
          kind,
          args: ["add", name, "--url", url, ...pairs("headers", "--header"), ...force],
        };
      }
      const command = str("command");
      if (command === "") return "Give the command that runs the server, or its URL.";
      const rest = Array.isArray(body.args)
        ? body.args.filter((a): a is string => typeof a === "string")
        : [];
      return {
        kind,
        args: ["add", name, ...pairs("env", "--env"), ...force, "--", command, ...rest],
      };
    }
    case "plugins": {
      const id = str("id");
      if (!/^[a-z]+$/.test(id)) return "Say which plugin.";
      if (action !== "enable" && action !== "disable")
        return 'Send {"action": "enable" | "disable", "id": …}.';
      return { kind, args: [action, id, ...(body.force === true ? ["--force"] : [])] };
    }
    default:
      return "Skills, mcp or plugins.";
  }
}

export interface WebApiOptions {
  /** The chat session, started on first use. */
  readonly session: (cwd?: string) => Promise<AgentSession>;
  /** An orchestrator for the project, with these settings and callbacks. */
  readonly orchestrator: (
    settings: WebRunSettings,
    extra: Partial<OrchestratorOptions>,
    cwd?: string,
  ) => Promise<Orchestrator>;
  /**
   * Where conversations outside any project live: a folder of the agent's
   * own, not in a project, so they share the memory outside projects (the
   * shared namespace). Without it, the folder the server started in.
   */
  readonly home?: string;
  /** Scheduled tasks: kept here, run by `tick` (the server calls it every half minute). */
  readonly schedules?: ScheduleStore;
  /** The usage ledger's lines (what each turn spent), for the dashboard. */
  readonly usage?: (since: Date) => readonly UsageEntry[];
  /** The system's scheduler (Task Scheduler), to run them with the server off. */
  readonly system?: SystemScheduler;
  /** Skills, MCP servers and plugins: listed, and changed by the command line's own commands. */
  readonly extensions?: Extensions;
  /** Where the agent keeps what it makes, and how to open a folder in the system's file manager. */
  readonly storage?: {
    readonly places: (project: string, conversation: string) => readonly StoragePlace[];
    readonly reveal: (path: string) => void;
  };
  /**
   * A memory's graph, and a memory's engrams: a project's (by its folder) or,
   * with null, the one outside projects. Only reads.
   */
  readonly graph?: {
    read: (project: string | null) => Promise<MemoryGraph>;
    engrams: (project: string | null, node: string) => Promise<GraphEngram[]>;
  };
  /** The memory upkeep report for the session's project (`/upkeep`): it changes nothing. */
  readonly upkeep?: (session: AgentSession) => Promise<string>;
  /** The saved leader and team of runs (AGENT_LEADER, AGENT_TEAM), as /leader and /team keep them. */
  readonly team?: {
    read(): { leader: string; team: string };
    save(choice: { leader?: string; team?: string }): void;
  };
  readonly projects?: {
    list(): readonly ProjectEntry[];
    /** No path: a folder of its own; `folders`: others it also works in. */
    add(path: string | undefined, name?: string, folders?: readonly string[]): ProjectEntry;
    remove?(name: string): boolean;
    /** Deletes it for good: off the list, its memory, conversations and runs (its folder stays). */
    delete?(name: string): Promise<{ sessions: number }>;
    /** What a removed project of this name or folder left, that a new one would take up. */
    leftovers?(path: string | undefined, name?: string): ProjectLeftovers | undefined;
    clearLeftovers?(left: ProjectLeftovers): Promise<void>;
    /** Sets the other folders of a listed project. */
    setFolders?(name: string, folders: readonly string[]): ProjectEntry;
  };
  readonly mode?: {
    read(): {
      auto: boolean;
      members: readonly string[];
      models: Readonly<Record<string, readonly string[]>>;
    };
    setAuto(auto: boolean): void;
    setMembers(members: readonly string[]): void;
    setModels(models: Readonly<Record<string, readonly string[]>>): void;
    chooseProvider(id: string): Provider | undefined;
    providerFor?(id: string): Provider | undefined;
    activeProvider(): Provider;
    modelsFor(id: string): Promise<readonly { id: string; name: string }[]>;
  };
  /** The providers and their switches; without it, none are listed. */
  readonly providers?: {
    /** At once: the switches, and what an earlier check found. */
    list(): Promise<readonly WebProvider[]>;
    /** Whether one can answer now, and if not why; `fresh` asks again. */
    check?(id: string, fresh?: boolean): Promise<WebProvider | undefined>;
    setEnabled(id: string, enabled: boolean): string | undefined;
  };
  /** Lines for a plan, as the command line prints them. */
  readonly describePlan?: (planned: Planned & { routes: Map<string, Route> }) => string[];
  /** Events kept for a browser that reconnects. Default: 500. */
  readonly backlog?: number;
}

export interface ApiAnswer {
  readonly status: number;
  readonly body: unknown;
}

const ok = (body: unknown, status = 200): ApiAnswer => ({ status, body });
const fail = (status: number, error: string): ApiAnswer => ({ status, body: { error } });

const MAX_TEXT = 60_000;

export class WebApi {
  readonly #options: WebApiOptions;
  readonly #listeners = new Set<(event: WebEvent) => void>();
  readonly #backlog: WebEvent[] = [];
  #seq = 0;

  #session: Promise<AgentSession> | undefined;
  #projectPath: string | undefined;
  #turn: { id: string; controller: AbortController; done: Promise<void> } | undefined;

  readonly #approvals = new Map<string, { approval: Approval; answer: (allow: boolean) => void }>();

  #reader: Promise<Orchestrator> | undefined;
  /** The run this server is running, and the orchestrator running it. */
  #running: { runId: string; orchestrator: Orchestrator; done: Promise<void> } | undefined;
  readonly #plans = new Map<
    string,
    { request: string; settings: WebRunSettings; planned: Planned; orchestrator: Orchestrator }
  >();
  readonly #replans = new Map<
    string,
    {
      runId: string;
      settings: WebRunSettings;
      proposal: ReplanProposal;
      orchestrator: Orchestrator;
    }
  >();

  constructor(options: WebApiOptions) {
    this.#options = options;
  }

  // ---- events -------------------------------------------------------------

  /** Listens to what happens; gets what was missed after `after` first. Returns how to stop. */
  subscribe(listener: (event: WebEvent) => void, after?: number): () => void {
    if (after !== undefined) {
      for (const event of this.#backlog) if (event.id > after) listener(event);
    }
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** `passing`: seen by who is connected, not kept for one that comes back (live output). */
  #publish(type: string, data: Record<string, unknown>, passing = false): void {
    const event: WebEvent = { id: ++this.#seq, type, data };
    if (!passing) {
      this.#backlog.push(event);
      const keep = this.#options.backlog ?? 500;
      if (this.#backlog.length > keep) this.#backlog.splice(0, this.#backlog.length - keep);
    }
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // A browser gone mid-write is dropped by its own connection's close.
      }
    }
  }

  // ---- approvals ----------------------------------------------------------

  #ask(question: Omit<Approval, "id" | "asked">, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    const approval: Approval = { ...question, id: randomUUID(), asked: new Date().toISOString() };
    return new Promise<boolean>((resolve) => {
      const answer = (allow: boolean) => {
        if (!this.#approvals.delete(approval.id)) return;
        signal?.removeEventListener("abort", refuse);
        this.#publish("approval_answered", { id: approval.id, allow });
        resolve(allow);
      };
      // A cancelled turn answers no to what it was waiting on.
      const refuse = () => {
        answer(false);
      };
      signal?.addEventListener("abort", refuse, { once: true });
      this.#approvals.set(approval.id, { approval, answer });
      this.#publish("approval", { ...approval });
    });
  }

  approvals(): Approval[] {
    return [...this.#approvals.values()].map((a) => a.approval);
  }

  // ---- chat ---------------------------------------------------------------

  async #chat(): Promise<AgentSession> {
    if (!this.#session) {
      const started = this.#options
        .session(this.#projectPath ?? this.#options.home)
        .then((session) => this.#attach(session));
      // A session that could not start (Grafeno down, say) is tried again at the next request.
      started.catch(() => {
        if (this.#session === started) this.#session = undefined;
      });
      this.#session = started;
    }
    return this.#session;
  }

  /** Opens the conversations of a project, or (undefined) those outside any project. */
  async #switchTo(path: string | undefined): Promise<void> {
    const current = await this.#chat();
    const folder = path ?? this.#options.home;
    if (folder !== undefined && current.memory.project.path === detectProject(folder).path) {
      this.#projectPath = path;
      return;
    }
    const next = this.#attach(await this.#options.session(folder));
    await current.close();
    (await this.#reader?.catch(() => undefined))?.close();
    this.#reader = undefined;
    for (const held of this.#plans.values()) held.orchestrator.close();
    this.#plans.clear();
    this.#projectPath = path;
    this.#session = Promise.resolve(next);
  }

  /** Commands of the open turn being watched: their output not sent yet, and their input. */
  readonly #live = new Map<
    string,
    { turn: string; pending: string; timer?: NodeJS.Timeout | undefined; stdin?: StdinWriter }
  >();

  /** Output sent a few times a second, not at every chunk. */
  #flush(call: string): void {
    const live = this.#live.get(call);
    if (!live) return;
    clearTimeout(live.timer);
    live.timer = undefined;
    if (live.pending === "") return;
    const text = live.pending;
    live.pending = "";
    this.#publish("tool_output", { turn: live.turn, call, text }, true);
  }

  #watch(call: ToolCall): LiveCall | undefined {
    const turn = this.#turn?.id;
    if (turn === undefined) return undefined;
    const live: {
      turn: string;
      pending: string;
      timer?: NodeJS.Timeout | undefined;
      stdin?: StdinWriter;
    } = {
      turn,
      pending: "",
    };
    this.#live.set(call.id, live);
    return {
      output: (chunk) => {
        live.pending += chunk;
        live.timer ??= setTimeout(() => {
          this.#flush(call.id);
        }, 150);
      },
      stdin: (writer) => {
        if (writer) live.stdin = writer;
        else delete live.stdin;
        this.#flush(call.id);
        this.#publish("tool_input", { turn, call: call.id, open: writer !== undefined });
      },
    };
  }

  /** A turn over: what it watched is gone. */
  #endLive(turn: string): void {
    for (const [call, live] of this.#live) {
      if (live.turn !== turn) continue;
      this.#flush(call);
      this.#live.delete(call);
    }
  }

  #attach(session: AgentSession): AgentSession {
    session.live = (call) => this.#watch(call);
    session.approve = (call, tool, decision) => {
      const detail = tool.describe?.(call.input);
      return this.#ask(
        {
          kind: "tool",
          tool: tool.name,
          action: describeCall(call),
          reason: decision.reason ?? "",
          ...(this.#turn ? { turn: this.#turn.id } : {}),
          ...(detail ? { detail: detail.slice(0, 4000) } : {}),
        },
        this.#turn?.controller.signal,
      );
    };
    return session;
  }

  async #state(): Promise<ApiAnswer> {
    const session = await this.#chat();
    return ok({
      project: session.memory.project.name,
      path: session.memory.project.path,
      gitRoot: session.memory.project.path
        ? (await git(session.memory.project.path, ["rev-parse", "--show-toplevel"])) || null
        : null,
      branch: session.memory.project.path
        ? (await git(session.memory.project.path, ["branch", "--show-current"])) || null
        : null,
      provider: { id: session.provider.id, name: session.provider.name },
      model: session.model,
      effort: session.effort ?? null,
      efforts: session.provider.efforts(session.model),
      mode: this.#options.mode?.read(),
      permissions: { mode: session.permissionMode, scope: session.permissionScope },
      busy: this.#turn !== undefined,
      turn: this.#turn?.id ?? null,
      running: this.#running?.runId ?? null,
      home: this.#options.home !== undefined,
      // In a project, or in the conversations outside any.
      inProject: this.#projectPath !== undefined || this.#options.home === undefined,
      approvals: this.approvals(),
      conversation: {
        id: session.conversation.id,
        title: session.conversation.title,
        entries: session.conversation.entries,
      },
      session: {
        turns: session.turns,
        conversationTurns: session.conversationTurns,
        usage: session.usage,
        context: session.context ?? null,
      },
      lastEvent: this.#seq,
    });
  }

  async #send(body: Record<string, unknown>, checkpoint = false): Promise<ApiAnswer> {
    const asked = Array.isArray(body.files)
      ? body.files.filter((f): f is string => typeof f === "string")
      : [];
    const given = checkpoint
      ? "/checkpoint"
      : typeof body.text === "string"
        ? body.text.trim()
        : "";
    // Files alone are a message too: the agent is asked to look at them.
    const text = given === "" && asked.length > 0 ? "Look at the attached files." : given;
    if (text === "") return fail(400, 'Send the message as JSON: {"text": "…"}.');
    if (text.length > MAX_TEXT) return fail(413, "That message is too long.");
    if (asked.length > MAX_ATTACHMENTS) {
      return fail(413, `Up to ${String(MAX_ATTACHMENTS)} files on one message.`);
    }
    if (this.#turn) return fail(409, "A message is being answered: wait, or cancel it.");
    const session = await this.#chat();
    const files: Attachment[] = [];
    for (const name of asked) {
      const found = findAttachment(session.conversation.id, name);
      if (!found) return fail(404, `${name} is not attached to this conversation: send it again.`);
      files.push(found);
    }
    const id = randomUUID();
    const controller = new AbortController();
    this.#publish("turn_started", {
      turn: id,
      text,
      ...(files.length > 0
        ? { files: files.map((f) => ({ name: f.name, type: f.type, size: f.size })) }
        : {}),
    });
    // A checkpoint is a turn of its own: the model saves where the work stands.
    const done = session
      .send(checkpoint ? session.memory.endOfSession() : text, {
        signal: controller.signal,
        ...(files.length > 0 ? { files } : {}),
        onEvent: (event) => {
          if (event.type === "text") this.#publish("text", { turn: id, text: event.text });
          else if (event.type === "tool_call") {
            this.#publish("tool_call", {
              turn: id,
              call: event.call.id,
              tool: event.call.name,
              action: describeCall(event.call),
            });
          } else if (event.type === "tool_result") {
            this.#flush(event.callId);
            this.#live.delete(event.callId);
            this.#publish("tool_result", {
              turn: id,
              call: event.callId,
              error: event.outcome.isError === true,
              content: event.outcome.content.slice(0, 2000),
            });
          }
        },
        onMemory: (recall) => {
          this.#publish("memory", { turn: id, memories: recall.memories.length });
        },
        onRenewal: (notice) => {
          this.#publish("renewal", { turn: id, notice });
        },
      })
      .then(
        (turn) => {
          this.#endLive(id);
          this.#publish("turn_ended", { turn: id, text: turn.result.text });
        },
        (error: unknown) => {
          const cancelled =
            controller.signal.aborted ||
            (error instanceof ModelError && error.kind === "cancelled");
          this.#endLive(id);
          this.#publish("turn_failed", {
            turn: id,
            cancelled,
            error: cancelled
              ? "Cancelled."
              : error instanceof Error
                ? error.message
                : String(error),
          });
        },
      )
      .finally(() => {
        if (this.#turn?.id === id) this.#turn = undefined;
      });
    this.#turn = { id, controller, done };
    return ok({ turn: id }, 202);
  }

  /** Waits for the chat turn going on, if any (tests, and closing). */
  async settled(): Promise<void> {
    await this.#turn?.done;
    await this.#running?.done;
  }

  // ---- runs ---------------------------------------------------------------

  async #store() {
    this.#reader ??= this.#options.orchestrator({}, {}, this.#projectPath);
    return (await this.#reader).store;
  }

  /** An orchestrator whose changes and questions reach the browser. */
  #runner(settings: WebRunSettings, runId: () => string | undefined): Promise<Orchestrator> {
    return this.#options.orchestrator(
      settings,
      {
        onChange: (change) => {
          const run = runId();
          if (change.type === "task") {
            this.#publish("task", {
              run,
              task: change.task,
              state: change.state,
              ...(change.reason === undefined ? {} : { reason: change.reason }),
            });
          } else {
            this.#publish("run", {
              run,
              state: change.state,
              ...(change.reason === undefined ? {} : { reason: change.reason }),
            });
          }
        },
        onDelivered: (info) => {
          this.#publish("delivered", { run: runId(), ...info });
        },
        ask: (question: Question) => {
          const run = runId();
          return this.#ask({
            kind: "run",
            action: question.action,
            reason: question.reason,
            ...(question.worker ? { worker: question.worker } : {}),
            ...(question.task ? { task: question.task } : {}),
            ...(run ? { run } : {}),
          });
        },
      },
      this.#projectPath,
    );
  }

  #drive(runId: string, orchestrator: Orchestrator): ApiAnswer {
    // The run is let go before its end is told, so a page that hears it can
    // start the next one at once (one run at a time).
    const release = () => {
      if (this.#running?.runId === runId) this.#running = undefined;
      orchestrator.close();
    };
    const done = orchestrator.runWithReplans(runId).then(
      (state) => {
        release();
        this.#publish("run_ended", { run: runId, state });
      },
      (error: unknown) => {
        release();
        this.#publish("run_ended", {
          run: runId,
          state: "failed",
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
    this.#running = { runId, orchestrator, done };
    return ok({ run: runId }, 202);
  }

  #busyRun(): ApiAnswer | undefined {
    return this.#running
      ? fail(409, `This server is running ${this.#running.runId}: one run at a time.`)
      : undefined;
  }

  async #plan(body: Record<string, unknown>): Promise<ApiAnswer> {
    const request = typeof body.request === "string" ? body.request.trim() : "";
    if (request === "") return fail(400, 'Say what to build: {"request": "…"}.');
    if (request.length > MAX_TEXT) return fail(413, "That request is too long.");
    const settings = runSettings(body.settings);
    if (typeof settings === "string") return fail(400, settings);
    // Only plans: the run it becomes gets an orchestrator of its own.
    const orchestrator = await this.#runner(settings, () => undefined);
    let planned: Awaited<ReturnType<Orchestrator["plan"]>>;
    try {
      planned = await orchestrator.plan(request);
    } catch (error) {
      orchestrator.close();
      return fail(422, error instanceof Error ? error.message : String(error));
    }
    const plan = randomUUID();
    this.#plans.set(plan, { request, settings, planned, orchestrator });
    return ok({
      plan,
      goal: planned.plan.goal,
      tasks: planned.order.map((taskId) => {
        const task = planned.plan.tasks.find((t) => t.id === taskId);
        const route = planned.routes.get(taskId);
        return {
          id: taskId,
          title: task?.title ?? taskId,
          kind: task?.kind ?? "",
          dependsOn: task?.dependsOn ?? [],
          route:
            route?.kind === "run"
              ? `${"provider" in route ? `${String(route.provider)}/` : ""}${route.model}${route.effort ? ` · ${route.effort}` : ""}`
              : (route?.reason ?? ""),
        };
      }),
      risks: planned.plan.risks,
      ...(planned.leader ? { leader: planned.leader } : {}),
      ...(planned.leaderMissing ? { leaderMissing: planned.leaderMissing } : {}),
      lines: this.#options.describePlan?.(planned) ?? [],
    });
  }

  async #startPlan(planId: string): Promise<ApiAnswer> {
    const held = this.#plans.get(planId);
    if (!held) return fail(404, "No such plan: plan it again.");
    const busy = this.#busyRun();
    if (busy) return busy;
    this.#plans.delete(planId);
    const { run, uncommitted } = await held.orchestrator.start(held.request, held.planned);
    const runner = await this.#runner(held.settings, () => run.id);
    held.orchestrator.close();
    this.#publish("run_started", { run: run.id, request: held.request, uncommitted });
    return this.#drive(run.id, runner);
  }

  async #resume(runId: string, body: Record<string, unknown>): Promise<ApiAnswer> {
    const store = await this.#store();
    const run = store.run(runId);
    if (!run) return fail(404, `No run ${runId} here.`);
    const busy = this.#busyRun();
    if (busy) return busy;
    if (liveness(store, runId).liveness === "running") {
      return fail(409, `Another process runs ${runId} now.`);
    }
    if (run.state === "completed" || run.state === "cancelled") {
      return fail(409, `${runId} is ${run.state}: there is nothing to resume.`);
    }
    const settings = runSettings(body.settings);
    if (typeof settings === "string") return fail(400, settings);
    const runner = await this.#runner(settings, () => runId);
    this.#publish("run_resumed", { run: runId });
    return this.#drive(runId, runner);
  }

  async #control(runId: string, control: "pause" | "cancel"): Promise<ApiAnswer> {
    if (this.#running?.runId === runId) {
      if (control === "pause") this.#running.orchestrator.pause();
      else this.#running.orchestrator.cancel();
      return ok({ status: "asked", message: `Asked ${runId} to ${control}.` });
    }
    const outcome = controlRun(await this.#store(), runId, control);
    if (outcome.status === "unknown") return fail(404, outcome.message);
    return ok(outcome);
  }

  async #decide(runId: string, taskId: string, body: Record<string, unknown>): Promise<ApiAnswer> {
    const verdict = body.verdict;
    if (verdict !== "approve" && verdict !== "retry" && verdict !== "fail") {
      return fail(400, 'Decide with {"verdict": "approve" | "retry" | "fail", "note": "…"}.');
    }
    if (this.#running?.runId === runId) {
      return fail(409, `This server is running ${runId}: pause it first.`);
    }
    const store = await this.#store();
    if (liveness(store, runId).liveness === "running") {
      return fail(409, `A process runs ${runId} now: pause it first.`);
    }
    const orchestrator = await this.#reader;
    if (!orchestrator) return fail(500, "No orchestrator.");
    const decided = await orchestrator.decide(runId, taskId, {
      verdict,
      ...(typeof body.note === "string" && body.note.trim() !== "" ? { note: body.note } : {}),
    });
    if (!decided.ok) return fail(409, decided.reason);
    this.#publish("task", { run: runId, task: taskId, state: decided.state, decided: verdict });
    return ok(decided);
  }

  async #proposeReplan(runId: string, body: Record<string, unknown>): Promise<ApiAnswer> {
    const busy = this.#busyRun();
    if (busy) return busy;
    const settings = runSettings(body.settings);
    if (typeof settings === "string") return fail(400, settings);
    const orchestrator = await this.#runner(settings, () => runId);
    let proposal: ReplanProposal;
    try {
      proposal = await orchestrator.proposeReplan(runId);
    } catch (error) {
      orchestrator.close();
      return fail(409, error instanceof Error ? error.message : String(error));
    }
    const id = randomUUID();
    this.#replans.set(id, { runId, settings, proposal, orchestrator });
    return ok({ replan: id, lines: describeReplan(proposal) });
  }

  #applyReplan(id: string): ApiAnswer {
    const held = this.#replans.get(id);
    if (!held) return fail(404, "No such replan: propose it again.");
    const busy = this.#busyRun();
    if (busy) return busy;
    this.#replans.delete(id);
    held.orchestrator.applyReplan(held.proposal);
    this.#publish("replanned", { run: held.runId, lines: describeReplan(held.proposal) });
    return this.#drive(held.runId, held.orchestrator);
  }

  // ---- scheduled tasks ----------------------------------------------------

  /** The task running now, if one is: one at a time. */
  #scheduled: string | undefined;

  /** Runs the scheduled tasks whose time came (a missed one once). Called on a timer. */
  async tick(now = new Date()): Promise<void> {
    const store = this.#options.schedules;
    if (!store || this.#scheduled) return;
    // Another process (the system's scheduler) may be running them.
    const release = store.lock();
    if (!release) return;
    try {
      for (const schedule of store.list()) {
        if (isDue(schedule, now)) await this.#runSchedule(schedule, now);
      }
    } finally {
      release();
    }
  }

  /** Keeps a file attached to the open conversation, for the next message. */
  async attach(name: string, bytes: Uint8Array): Promise<ApiAnswer> {
    const session = await this.#chat();
    try {
      const saved = saveAttachment(session.conversation.id, name, bytes);
      return ok({
        file: { name: saved.name, type: saved.type, size: saved.size },
        conversation: session.conversation.id,
      });
    } catch (error) {
      return fail(413, error instanceof Error ? error.message : String(error));
    }
  }

  /** A file attached to a conversation of this project, to show it (an image's thumbnail). */
  async attachment(conversation: string, name: string): Promise<Attachment | undefined> {
    await this.#chat();
    try {
      return findAttachment(conversation, name);
    } catch {
      return undefined;
    }
  }

  /** Runs one task now and says how it went (the command line's `schedules run`). */
  async runScheduleNow(id: string): Promise<string> {
    const store = this.#options.schedules;
    const schedule = store?.get(id);
    if (!store || !schedule) return "No such scheduled task.";
    const release = store.lock();
    if (!release) return "Scheduled tasks are running elsewhere: wait for them.";
    try {
      await this.#runSchedule(schedule, new Date());
    } finally {
      release();
    }
    const last = store.get(id)?.last;
    return last ? `${last.ok ? "Done" : "Failed"}: ${last.text}` : "It did not run.";
  }

  /** Runs the tasks on a timer; returns how to stop. */
  startSchedules(every = 30_000): () => void {
    const timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, every);
    timer.unref();
    void this.tick().catch(() => undefined);
    return () => {
      clearInterval(timer);
    };
  }

  /**
   * One task, in a session of its own (the page's conversation is left as it
   * is): nobody is there to answer, so what would be asked is refused,
   * unless the task may change things by itself.
   */
  async #runSchedule(schedule: Schedule, now: Date): Promise<void> {
    const store = this.#options.schedules;
    if (!store) return;
    this.#scheduled = schedule.id;
    // Noted first, so a task that fails or takes long is not started again.
    store.ran(schedule.id, now);
    this.#publish("schedule_started", { id: schedule.id, name: schedule.name });
    let session: AgentSession | undefined;
    let result: { ok: boolean; text: string; conversation?: string };
    const controller = new AbortController();
    const limit = setTimeout(() => {
      controller.abort();
    }, 30 * 60_000);
    try {
      session = await this.#options.session(schedule.project ?? this.#options.home);
      session.approve = () => false;
      session.usageSource = "schedule";
      if (schedule.provider) {
        const provider = this.#options.mode?.providerFor?.(schedule.provider);
        if (!provider) throw new Error(`${schedule.provider} is switched off or not ready.`);
        await session.setProvider(provider);
      }
      if (schedule.changes) session.setUnattended(true);
      const turn = await session.send(
        `Scheduled task "${schedule.name}". Nobody is watching: do it, then say briefly what was done and how it went.\n\n${schedule.prompt}`,
        { signal: controller.signal },
      );
      result = {
        ok: true,
        text: turn.result.text.slice(0, 2000),
        conversation: session.conversation.id,
      };
    } catch (error) {
      result = {
        ok: false,
        text: error instanceof Error ? error.message : String(error),
        ...(session ? { conversation: session.conversation.id } : {}),
      };
    } finally {
      clearTimeout(limit);
      await session?.close().catch(() => undefined);
      this.#scheduled = undefined;
    }
    store.ran(schedule.id, now, { at: new Date().toISOString(), ...result });
    this.#publish("schedule_ended", { id: schedule.id, name: schedule.name, ok: result.ok });
  }

  /** A deleted conversation leaves no link behind: a scheduled task's last run points nowhere. */
  #forgetConversation(id: string): void {
    // Its attached files go with it.
    dropAttachments(id);
    const store = this.#options.schedules;
    if (!store) return;
    for (const s of store.list()) {
      if (s.last?.conversation === id) {
        const last = { ...s.last };
        delete last.conversation;
        store.ran(s.id, new Date(s.lastRun ?? s.created), last);
      }
    }
  }

  #scheduleView(schedule: Schedule): Record<string, unknown> {
    return {
      ...schedule,
      next: schedule.enabled ? (nextOf(schedule)?.toISOString() ?? null) : null,
      running: this.#scheduled === schedule.id,
    };
  }

  // ---- routing ------------------------------------------------------------

  /** Answers one request of a paired browser. `body` is the parsed JSON of a change. */
  async route(method: string, path: string, body: Record<string, unknown>): Promise<ApiAnswer> {
    const reading = method === "GET";
    const parts = path.split("/").filter(Boolean).slice(1).map(decodeURIComponent);
    const [a, b, c, d, e] = parts;
    switch (a) {
      case "state":
        if (reading && !b) return this.#state();
        break;
      case "chat":
        if (!reading && !b) return this.#send(body);
        if (!reading && b === "checkpoint" && !c) return this.#send(body, true);
        if (!reading && b === "fresh" && !c) {
          if (this.#turn) return fail(409, "Wait for the current answer.");
          const session = await this.#chat();
          return ok({ notice: await session.freeContext("asked for (fresh, from the page)") });
        }
        if (!reading && b === "cancel" && !c) {
          if (!this.#turn) return ok({ cancelled: false });
          this.#turn.controller.abort();
          return ok({ cancelled: true });
        }
        break;
      case "input":
        // Written to a running command's input: an answer to what it asks, or its end.
        if (!reading && b && !c) {
          const stdin = this.#live.get(b)?.stdin;
          if (!stdin) return fail(404, "That command is not waiting for input.");
          if (body.end === true) {
            stdin.end();
            return ok({ ended: true });
          }
          if (typeof body.text !== "string" || body.text.length > 10_000)
            return fail(400, 'Send {"text": "…"} (a line, newline included) or {"end": true}.');
          stdin.write(body.text);
          return ok({ written: true });
        }
        break;
      case "usage": {
        if (!reading || b) break;
        const asked = Number(typeof body.days === "string" ? body.days : "7");
        const days = Number.isInteger(asked) && asked >= 1 && asked <= 90 ? asked : 7;
        const since = new Date(Date.now() - (days + 1) * 24 * 3600_000);
        return ok({ usage: summarizeUsage(this.#options.usage?.(since) ?? [], { days }) });
      }
      case "extensions": {
        const extensions = this.#options.extensions;
        if (!extensions)
          return reading ? ok({ available: false }) : fail(404, "Not available here.");
        const session = await this.#chat();
        const cwd = session.workspace.root;
        if (reading && !b) return ok({ available: true, ...(await extensions.list(cwd)) });
        if (reading || !b || c) break;
        const args = extensionArgs(b, body);
        if (typeof args === "string") return fail(400, args);
        const ran = await extensions.run(args.kind, args.args, cwd);
        return ran.code === 0
          ? ok({ output: ran.lines, ...(await extensions.list(cwd)) })
          : fail(
              ran.code === 2 ? 400 : 502,
              ran.lines.filter((l) => l.trim() !== "").join("\n") || "It did not work.",
            );
      }
      case "storage": {
        const storage = this.#options.storage;
        if (!storage) return reading ? ok({ places: [] }) : fail(404, "Not available here.");
        const session = await this.#chat();
        const places = storage.places(session.memory.project.name, session.conversation.id);
        if (reading && !b)
          return ok({ places: places.map((p) => ({ ...p, exists: existsSync(p.path) })) });
        if (!reading && b === "open" && !c) {
          // Only a place listed here: the request names it, never a path.
          const place = places.find((p) => p.id === body.id);
          if (!place) return fail(404, "No such place.");
          if (!existsSync(place.path)) return fail(404, "Nothing is kept there yet.");
          storage.reveal(place.path);
          return ok({ opened: true });
        }
        break;
      }
      case "schedules": {
        const store = this.#options.schedules;
        if (!store) break;
        if (reading && !b) return ok({ schedules: store.list().map((s) => this.#scheduleView(s)) });
        if (b === "system" && !c) {
          const system = this.#options.system;
          if (!system) return reading ? ok({ system: null }) : fail(404, "Not available here.");
          try {
            if (reading) return ok({ system: await system.status() });
            if (body.installed === true) return ok({ system: await system.install(5) });
            if (body.installed === false) return ok({ system: await system.uninstall() });
            return fail(400, 'Send {"installed": true} or false.');
          } catch (error) {
            return fail(502, error instanceof Error ? error.message : String(error));
          }
        }
        try {
          if (!reading && !b) return ok({ schedule: this.#scheduleView(store.add(body)) });
          if (!reading && b && !c) {
            return ok({ schedule: this.#scheduleView(store.update(b, body)) });
          }
        } catch (error) {
          return fail(400, error instanceof Error ? error.message : String(error));
        }
        if (!reading && b && c === "delete" && !d) {
          if (this.#scheduled === b) return fail(409, "It is running: wait for it to end.");
          return store.remove(b) ? ok({ deleted: true }) : fail(404, "No such scheduled task.");
        }
        if (!reading && b && c === "run" && !d) {
          const schedule = store.get(b);
          if (!schedule) return fail(404, "No such scheduled task.");
          if (this.#scheduled) return fail(409, "A scheduled task is running: wait for it.");
          const release = store.lock();
          if (!release) return fail(409, "Scheduled tasks are running elsewhere: wait for them.");
          void this.#runSchedule(schedule, new Date()).finally(release);
          return ok({ started: true });
        }
        break;
      }
      case "approvals":
        if (reading && !b) return ok({ approvals: this.approvals() });
        if (!reading && b && !c) {
          if (typeof body.allow !== "boolean")
            return fail(400, 'Answer with {"allow": true|false}.');
          const waiting = this.#approvals.get(b);
          if (!waiting) return fail(404, "That question was answered or is gone.");
          waiting.answer(body.allow);
          return ok({ answered: true });
        }
        break;
      case "sessions": {
        const session = await this.#chat();
        // Another project's conversations (or, with "", those outside any), without opening it.
        if (reading && !b && typeof body.project === "string") {
          const folder =
            body.project === ""
              ? this.#options.home
              : this.#options.projects?.list().find((p) => p.path === body.project)?.path;
          if (folder === undefined) return fail(404, "That project is not in the project list.");
          return ok({
            sessions: session.store.list(detectProject(folder, process.env.AGENT_PROJECT).name),
          });
        }
        if (reading && !b) return ok({ sessions: session.conversations() });
        if (this.#turn && !reading)
          return fail(409, "A message is being answered: wait, or cancel it.");
        if (!reading && b === "new" && !c) {
          const provider =
            body.provider === undefined
              ? undefined
              : typeof body.provider === "string"
                ? this.#options.mode?.providerFor?.(body.provider)
                : undefined;
          if (body.provider !== undefined && !provider)
            return fail(400, "Choose a provider that is connected and switched on.");
          await session.newConversation();
          if (provider) await session.setProvider(provider);
          return ok({ conversation: session.conversation.id });
        }
        if (!reading && b && c === "resume" && !d) {
          const saved = session.store.load(session.memory.project.name, b);
          if (!saved) return fail(404, "No such conversation.");
          const provider = saved.provider
            ? this.#options.mode?.providerFor?.(saved.provider)
            : undefined;
          // Its provider switched off or gone, it still opens: it goes on with the one in use.
          const unavailable =
            saved.provider !== undefined &&
            saved.provider !== session.provider.id &&
            this.#options.mode?.providerFor !== undefined &&
            !provider;
          const resumed = await session.resume(b);
          if (!resumed) return fail(404, "No such conversation.");
          if (provider) {
            const model = saved.model;
            await session.setProvider(provider);
            if (model && model !== session.model) await session.setModel(model);
          }
          return ok({
            conversation: resumed.id,
            ...(unavailable
              ? {
                  notice: `${saved.provider ?? ""} is switched off or not ready: this conversation goes on with ${session.provider.name}.`,
                }
              : {}),
          });
        }
        if (!reading && b && c === "delete" && !d) {
          // Another project's (or, with "", one outside any), without opening it.
          if (typeof body.project === "string") {
            const folder =
              body.project === ""
                ? this.#options.home
                : this.#options.projects?.list().find((p) => p.path === body.project)?.path;
            if (folder === undefined) return fail(404, "That project is not in the project list.");
            const name = detectProject(folder, process.env.AGENT_PROJECT).name;
            if (name !== session.memory.project.name || b !== session.conversation.id) {
              if (!session.store.remove(name, b)) return fail(404, "No such conversation.");
              this.#forgetConversation(b);
              return ok({ deleted: true });
            }
          }
          // The one open: a new, empty one takes its place first, so nothing of it stays on screen.
          const open = b === session.conversation.id;
          if (open) await session.deleteOpenConversation();
          else if (!session.deleteConversation(b)) return fail(404, "No such conversation.");
          this.#forgetConversation(b);
          return ok({ deleted: true, ...(open ? { conversation: session.conversation.id } : {}) });
        }
        break;
      }
      case "folders": {
        // The folder picker: the folders (never the files) in a folder on this computer.
        if (!reading || b) break;
        return ok(await listFolders(body.path));
      }
      case "projects": {
        const projects = this.#options.projects;
        if (!projects) break;
        if (reading && !b) {
          const current = (await this.#chat()).memory.project;
          return ok({ projects: projects.list(), current });
        }
        if (this.#turn || this.#running) return fail(409, "Wait for the current work to finish.");
        if (!reading && b === "new" && !c) {
          // The folder is optional (then the project gets one of its own); others may join it.
          const path = body.path === undefined || body.path === "" ? undefined : body.path;
          const folders = body.folders ?? [];
          if (!Array.isArray(folders) || folders.length > 20)
            return fail(400, "Choose up to 20 other folders.");
          for (const folder of [path, ...(folders as unknown[])]) {
            if (folder === undefined) continue;
            const why = localFolderProblem(folder);
            if (why) return fail(400, why);
          }
          const name =
            typeof body.name === "string" && body.name.trim() !== "" ? body.name : undefined;
          if (path === undefined && name === undefined)
            return fail(400, "Name the project, or choose its folder.");
          // An earlier project of this name or folder left conversations or runs: the person
          // says whether the new one goes on with them (and its memory) or starts afresh.
          const left = projects.leftovers?.(path as string | undefined, name);
          if (left) {
            if (body.leftovers === "clear") {
              try {
                await projects.clearLeftovers?.(left);
              } catch (error) {
                return fail(
                  502,
                  `Could not clear what the earlier project left: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            } else if (body.leftovers !== "keep") {
              // Not made yet: the answer is a question, not a failure.
              return ok({
                project: null,
                problem: `An earlier project ${left.name} left ${String(left.sessions)} conversation${left.sessions === 1 ? "" : "s"}${left.runs ? " and runs" : ""}, and its memory.`,
                leftovers: { sessions: left.sessions, runs: left.runs, name: left.name },
              });
            }
          }
          try {
            return ok({
              project: projects.add(path as string | undefined, name, folders as string[]),
            });
          } catch (error) {
            return fail(400, error instanceof Error ? error.message : String(error));
          }
        }
        if (!reading && b === "folders" && !c) {
          // The other folders of a project already made: added or taken out.
          const target = projects.list().find((p) => p.path === body.path);
          if (!target) return fail(404, "That project is not in the project list.");
          if (!projects.setFolders) return fail(404, "Folders cannot be changed here.");
          const folders = body.folders;
          if (!Array.isArray(folders) || folders.length > 20)
            return fail(400, 'Send {"path", "folders": [up to 20 folders]}.');
          for (const folder of folders as unknown[]) {
            const why = localFolderProblem(folder);
            if (why) return fail(400, why);
          }
          let changed: ProjectEntry;
          try {
            changed = projects.setFolders(target.name, folders as string[]);
          } catch (error) {
            return fail(400, error instanceof Error ? error.message : String(error));
          }
          // Open now: its tools take the new folders at once.
          const session = await this.#chat();
          if (session.memory.project.path === target.path)
            await session.setFolders(changed.folders ?? []);
          return ok({ project: changed });
        }
        if (!reading && b === "select" && !c) {
          // null: back to the conversations outside any project.
          if (body.path === null && this.#options.home !== undefined) {
            await this.#switchTo(undefined);
            return ok({ project: null });
          }
          const target = projects.list().find((p) => p.path === body.path);
          if (!target) return fail(404, "That project is not in the project list.");
          await this.#switchTo(target.path);
          return ok({ project: target });
        }
        if (!reading && b === "remove" && !c) {
          const target = projects.list().find((p) => p.path === body.path);
          if (!target) return fail(404, "That project is not in the project list.");
          // Its conversations, when asked, go too: read where they are kept before it leaves.
          const session = await this.#chat();
          const store = session.store;
          const name = detectProject(target.path, process.env.AGENT_PROJECT).name;
          const open = session.memory.project.path === target.path;
          // The open project leaves: the page goes on outside projects (or, with no such place, stays).
          if (open && this.#options.home !== undefined) await this.#switchTo(undefined);
          else if (open)
            return fail(409, "Open another project before removing this one from the list.");
          let deleted = 0;
          if (body.conversations === true) {
            // For good: its memory too, so a project made later with its name starts afresh.
            if (projects.delete) {
              try {
                deleted = (await projects.delete(target.name)).sessions;
              } catch (error) {
                return fail(
                  502,
                  `Its memory could not be dropped, so nothing was deleted: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
              return ok({ removed: true, conversations: deleted, switched: open });
            }
            for (const saved of store.list(name)) if (store.remove(name, saved.id)) deleted++;
          }
          if (!projects.remove?.(target.name))
            return fail(409, "Could not remove the project from the list.");
          return ok({ removed: true, conversations: deleted, switched: open });
        }
        break;
      }
      case "team": {
        const team = this.#options.team;
        if (!team || b) break;
        if (reading) return ok(team.read());
        const settings = runSettings({ leader: body.leader, team: body.team });
        if (typeof settings === "string") return fail(400, settings);
        if (settings.leader === undefined && settings.team === undefined)
          return fail(400, "Choose a leader, a team, or both.");
        try {
          team.save({
            ...(settings.leader === undefined ? {} : { leader: settings.leader }),
            ...(settings.team === undefined ? {} : { team: settings.team }),
          });
        } catch (error) {
          return fail(400, error instanceof Error ? error.message : String(error));
        }
        return ok(team.read());
      }
      case "mode": {
        const mode = this.#options.mode;
        if (!mode) break;
        if (reading && !b) return ok(mode.read());
        if (!reading && !b) {
          if (this.#turn) return fail(409, "Wait for the current answer.");
          if (typeof body.auto === "boolean") {
            mode.setAuto(body.auto);
            await (await this.#chat()).setProvider(mode.activeProvider());
          } else if (
            Array.isArray(body.members) &&
            body.members.every((m) => typeof m === "string" && PROVIDER_ID.test(m))
          ) {
            try {
              mode.setMembers(body.members);
            } catch (error) {
              return fail(400, error instanceof Error ? error.message : String(error));
            }
          } else if (
            body.models &&
            typeof body.models === "object" &&
            !Array.isArray(body.models)
          ) {
            const models = body.models as Record<string, unknown>;
            // Saved in the settings file: only names that cannot break its lines or its format.
            if (
              !Object.entries(models).every(
                ([id, list]) =>
                  PROVIDER_ID.test(id) &&
                  Array.isArray(list) &&
                  list.length <= 200 &&
                  list.every((m) => typeof m === "string" && MODEL_ID.test(m)),
              )
            )
              return fail(400, "Models must be lists of model ids, under known provider ids.");
            try {
              mode.setModels(models as Record<string, string[]>);
            } catch (error) {
              return fail(400, error instanceof Error ? error.message : String(error));
            }
          } else {
            return fail(400, "Choose Auto, its providers, or its models.");
          }
          return ok(mode.read());
        }
        break;
      }
      case "model":
        if (!reading && !b) return this.#model(body);
        break;
      case "models":
        if (reading && !b) {
          const session = await this.#chat();
          const models = await session.provider.models().catch(() => []);
          return ok({
            models: models.map((m) => ({
              id: m.id,
              name: m.name,
              ...(m.hint === undefined ? {} : { hint: m.hint }),
            })),
            efforts: session.provider.efforts(session.model),
          });
        }
        break;
      case "changes":
        // What the work changed in the project, as git sees it: it only reads.
        if (reading && !b) {
          const path = (await this.#chat()).memory.project.path;
          return ok(path ? await changes(path) : { files: [], added: 0, removed: 0 });
        }
        break;
      case "permissions":
        if (!reading && !b) {
          const session = await this.#chat();
          if (body.mode === null) {
            session.setPermissions(undefined);
          } else if (isPermissionMode(body.mode)) {
            session.setPermissions(body.mode, body.subagents === true);
          } else {
            return fail(400, 'Choose {"mode": "ask" | "auto" | "skip" | null}.');
          }
          return ok({ mode: session.permissionMode, scope: session.permissionScope });
        }
        break;
      case "providers": {
        const providers = this.#options.providers;
        if (reading && !b) return ok({ providers: providers ? await providers.list() : [] });
        if (reading && b && c === "status" && !d) {
          const found = providers?.check
            ? await providers.check(b, body.fresh === "1")
            : (await providers?.list())?.find((p) => p.id === b);
          return found ? ok(found) : fail(404, `No provider ${b}.`);
        }
        if (reading && b && c === "models" && !d) {
          const mode = this.#options.mode;
          return mode ? ok({ models: await mode.modelsFor(b) }) : fail(404, "No model list.");
        }
        if (!reading && b && !c) {
          if (typeof body.enabled !== "boolean") return fail(400, 'Send {"enabled": true|false}.');
          const said = providers?.setEnabled(b, body.enabled);
          return said === undefined ? fail(404, `No provider ${b}.`) : ok({ message: said });
        }
        break;
      }
      case "runs": {
        if (reading && !b) {
          const store = await this.#store();
          return ok({
            runs: store.runs().map((run) => {
              const tasks = store.tasks(run.id);
              return {
                ...run,
                tasks: tasks.length,
                done: tasks.filter((t) => t.state === "completed").length,
                waiting: tasks.filter((t) => t.state === "review").length,
                live:
                  this.#running?.runId === run.id || liveness(store, run.id).liveness === "running",
              };
            }),
          });
        }
        if (!reading && b === "plan" && !c) return this.#plan(body);
        if (!reading && b === "plan" && c && d === "start" && !e) return this.#startPlan(c);
        if (!reading && b === "replan" && c && d === "apply" && !e) return this.#applyReplan(c);
        if (!b) break;
        if (reading && !c) {
          const store = await this.#store();
          const run = store.run(b);
          if (!run) return fail(404, `No run ${b} here.`);
          const report = (await this.#reader)?.report(b);
          return ok({
            run: {
              ...run,
              live:
                this.#running?.runId === run.id || liveness(store, run.id).liveness === "running",
            },
            tasks: store.tasks(b).map((t) => ({
              id: t.id,
              title: t.spec.title,
              kind: t.spec.kind,
              state: t.state,
              attempts: t.attempts,
              model: t.model ?? null,
              reason: t.reason ?? null,
              dependsOn: t.spec.dependsOn,
            })),
            report: report ? describeReport(report) : [],
          });
        }
        if (reading) break;
        if (c === "pause" && !d) return this.#control(b, "pause");
        if (c === "cancel" && !d) return this.#control(b, "cancel");
        if (c === "resume" && !d) return this.#resume(b, body);
        if (c === "replan" && !d) return this.#proposeReplan(b, body);
        if (c === "tasks" && d && e === "decide") return this.#decide(b, d, body);
        break;
      }
      case "memory": {
        if (reading && (b === "graph" || b === "engrams") && !c && this.#options.graph) {
          const project = body.project === undefined || body.project === "" ? null : body.project;
          if (project !== null && typeof project !== "string") return fail(400, "Name a project.");
          try {
            if (b === "graph") return ok(await this.#options.graph.read(project));
            if (typeof body.node !== "string" || !/^[\w-]{1,64}$/.test(body.node))
              return fail(400, "Name a memory: ?node=<id>.");
            return ok({ engrams: await this.#options.graph.engrams(project, body.node) });
          } catch (error) {
            if (error instanceof NotAProject) return fail(404, error.message);
            return fail(502, error instanceof Error ? error.message : String(error));
          }
        }
        const session = await this.#chat();
        if (reading && b === "upkeep" && !c && this.#options.upkeep) {
          try {
            return ok({ text: await this.#options.upkeep(session) });
          } catch (error) {
            return fail(502, error instanceof Error ? error.message : String(error));
          }
        }
        if (reading && b === "palace" && !c) {
          return memoryAnswer(await session.vault.call("palace_map", {}));
        }
        if (reading && b === "recall" && !c) {
          const query = typeof body.q === "string" ? body.q.trim() : "";
          if (query === "") return fail(400, "Ask with ?q=…");
          return memoryAnswer(await session.vault.call("recall", { query, limit: 10 }));
        }
        // Only Grafeno's reading tools: the page shows the memory, it does not change it.
        // A room as the agent enters it, what is known there and what is not
        // (palace_reflect), and the rooms its memories were used with (engrams).
        if (reading && b === "rooms" && c) {
          const tool = !d
            ? "palace_enter"
            : d === "reflect"
              ? "palace_reflect"
              : d === "associated"
                ? "palace_associate"
                : undefined;
          if (tool) return memoryAnswer(await session.vault.call(tool, { room: c }));
        }
        // One memory with its facts, how it changed, and the memories used with it.
        if (reading && b === "nodes" && c) {
          const tool = !d
            ? "get_node"
            : d === "timeline"
              ? "timeline"
              : d === "engrams"
                ? "engrams"
                : undefined;
          if (tool) return memoryAnswer(await session.vault.call(tool, { id: c }));
        }
        // The memory's health: size, likely duplicates, weak memories, engrams
        // that faded; and the contradictions on record.
        if (reading && b === "health" && !c) {
          const [maintain, contradictions] = await Promise.all([
            session.vault.call("maintain", {}),
            session.vault.call("contradictions", {}),
          ]);
          return {
            status: 200,
            body: {
              maintain: memoryAnswer(maintain).body,
              contradictions: memoryAnswer(contradictions).body,
            },
          };
        }
        break;
      }
    }
    return fail(404, "Not found");
  }

  async #model(body: Record<string, unknown>): Promise<ApiAnswer> {
    if (this.#turn) return fail(409, "A message is being answered: wait, or cancel it.");
    const session = await this.#chat();
    if (body.provider !== undefined) {
      if (typeof body.provider !== "string") return fail(400, "Name a provider.");
      // For this conversation only, or (by default) also as the agent's provider.
      const provider =
        body.conversation === true
          ? this.#options.mode?.providerFor?.(body.provider)
          : this.#options.mode?.chooseProvider(body.provider);
      if (!provider) return fail(404, "No such provider or it is switched off.");
      await session.setProvider(provider);
    }
    if (body.model !== undefined) {
      if (typeof body.model !== "string" || body.model.trim() === "") {
        return fail(400, 'Name a model: {"model": "…"}.');
      }
      await session.setModel(body.model.trim());
    }
    if (body.effort !== undefined) {
      if (
        typeof body.effort !== "string" ||
        (body.effort !== "default" &&
          !session.provider.efforts(session.model).includes(body.effort))
      ) {
        return fail(
          400,
          `Choose an effort of ${session.provider.efforts(session.model).join(", ")}.`,
        );
      }
      await session.setEffort(body.effort);
    }
    return ok({ model: session.model, effort: session.effort ?? null });
  }

  /** Stops what runs here: the chat turn is cancelled, the run paused. */
  async close(): Promise<void> {
    this.#turn?.controller.abort();
    this.#running?.orchestrator.pause();
    for (const { answer } of this.#approvals.values()) answer(false);
    await this.settled().catch(() => undefined);
    for (const held of this.#plans.values()) held.orchestrator.close();
    for (const held of this.#replans.values()) held.orchestrator.close();
    (await this.#reader?.catch(() => undefined))?.close();
    await (await this.#session?.catch(() => undefined))?.close();
  }
}

/** What Grafeno answered: its text, and its data when it gave some. */
/**
 * Why a folder cannot be a project's: it must be an absolute path on this
 * computer, not a network share (\\server\share, //server/share) nor a
 * device path (\\?\, \\.\), which the agent would create and work in.
 */
function localFolderProblem(folder: unknown): string | undefined {
  if (typeof folder !== "string" || !isAbsolute(folder))
    return "Choose an absolute folder path for the project.";
  if (/^[\\/]{2}/.test(folder) || folder.includes("\0"))
    return "Choose a folder on this computer, not a network or device path.";
  return undefined;
}

/** A folder's folders for the picker, its parent, and where one may start (drives, home). */
async function listFolders(asked: unknown): Promise<{
  path: string;
  parent: string | null;
  folders: { name: string; path: string }[];
  roots: { name: string; path: string }[];
  problem?: string;
}> {
  const home = homedir();
  const roots = [
    { name: "Home", path: home },
    ...(process.platform === "win32"
      ? "CDEFGHIJKLMNOPQRSTUVWXYZ"
          .split("")
          .map((letter) => `${letter}:\\`)
          .filter((drive) => existsSync(drive))
          .map((drive) => ({ name: drive, path: drive }))
      : [{ name: "/", path: "/" }]),
  ];
  const path =
    typeof asked === "string" && asked !== "" && !localFolderProblem(asked) ? resolve(asked) : home;
  const parent = dirname(path) === path ? null : dirname(path);
  try {
    const entries = await readdir(path, { withFileTypes: true });
    const folders = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !e.name.startsWith("$"))
      .map((e) => ({ name: e.name, path: join(path, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    return { path, parent, folders, roots };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      path,
      parent,
      folders: [],
      roots,
      problem: code === "EPERM" || code === "EACCES" ? "Not allowed to read it." : "Not found.",
    };
  }
}

/** Thrown by a graph reader asked for a folder that is not one of the projects. */
export class NotAProject extends Error {}

function memoryAnswer(answer: { text: string; isError: boolean; data?: unknown }): ApiAnswer {
  return answer.isError
    ? fail(502, answer.text)
    : ok({ text: answer.text, data: answer.data ?? null });
}

/** A run's settings from a browser: only what is known, each checked. */
export function runSettings(value: unknown): WebRunSettings | string {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return "settings must be an object";
  const v = value as Record<string, unknown>;
  const out: {
    mode?: Autonomy;
    workers?: number;
    review?: boolean;
    leader?: string;
    team?: string;
    light?: boolean;
    limits?: { tokens?: number; workMs?: number; retries?: number };
  } = {};
  if (v.mode !== undefined) {
    if (!(AUTONOMY as readonly unknown[]).includes(v.mode)) {
      return `mode is one of ${AUTONOMY.join(", ")}`;
    }
    out.mode = v.mode as Autonomy;
  }
  if (v.workers !== undefined) {
    if (
      typeof v.workers !== "number" ||
      !Number.isInteger(v.workers) ||
      v.workers < 1 ||
      v.workers > 8
    ) {
      return "workers is a whole number from 1 to 8";
    }
    out.workers = v.workers;
  }
  if (v.review !== undefined) {
    if (typeof v.review !== "boolean") return "review is true or false";
    out.review = v.review;
  }
  if (v.leader !== undefined) {
    if (typeof v.leader !== "string" || (v.leader !== "" && !assignee(v.leader))) {
      return "leader is provider or provider/model";
    }
    out.leader = v.leader;
  }
  if (v.team !== undefined) {
    if (
      typeof v.team !== "string" ||
      v.team.length > 4000 ||
      (v.team !== "" && !v.team.split(",").every((entry) => assignee(entry.trim())))
    ) {
      return "team is provider/model or provider entries, comma-separated";
    }
    out.team = v.team;
  }
  if (v.light !== undefined) {
    if (typeof v.light !== "boolean") return "light is true or false";
    out.light = v.light;
  }
  if (v.limits !== undefined) {
    if (typeof v.limits !== "object" || v.limits === null || Array.isArray(v.limits))
      return "limits is an object";
    const raw = v.limits as Record<string, unknown>;
    const limits: { tokens?: number; workMs?: number; retries?: number } = {};
    for (const key of ["tokens", "workMs", "retries"] as const) {
      const value = raw[key];
      if (value === undefined || value === null) continue;
      if (typeof value !== "number" || !Number.isInteger(value) || value <= 0)
        return `limits.${key} is a whole number above 0`;
      limits[key] = value;
    }
    if (Object.keys(limits).length > 0) out.limits = limits;
  }
  return out;
}

/** `provider` or `provider/model`, with ids that cannot break a settings line. */
function assignee(value: string): boolean {
  const at = value.indexOf("/");
  const provider = at < 0 ? value : value.slice(0, at);
  return PROVIDER_ID.test(provider) && (at < 0 || MODEL_ID.test(value.slice(at + 1)));
}

/** A provider's id, as the registry names them ("claude-code", "lm-studio"). */
const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/**
 * A model's id as providers write them ("gpt-5.5", "qwen2.5:7b",
 * "openai/gpt-oss-20b"): no spaces, no line breaks, and none of the
 * settings' own separators (`,` and `;`).
 */
const MODEL_ID = /^[\w.:/@+-]{1,200}$/;

/** Runs a reading git command in the project; empty when git is not there or refuses. */
function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((done) => {
    execFile("git", args, { cwd, timeout: 10_000, windowsHide: true }, (error, stdout) => {
      done(error ? "" : stdout.trim());
    });
  });
}

export interface WebChanges {
  readonly files: readonly {
    readonly path: string;
    readonly added: number;
    readonly removed: number;
    readonly status: "modified" | "new";
  }[];
  readonly added: number;
  readonly removed: number;
}

/** The working tree's changes against HEAD, and the files git does not track yet. */
async function changes(cwd: string): Promise<WebChanges> {
  const [numstat, untracked] = await Promise.all([
    git(cwd, ["diff", "--numstat", "HEAD"]),
    git(cwd, ["ls-files", "--others", "--exclude-standard"]),
  ]);
  const files: WebChanges["files"][number][] = [];
  for (const line of numstat.split("\n")) {
    const [added, removed, ...path] = line.split("\t");
    if (!added || path.length === 0) continue;
    // A binary file says "-": counted as no lines.
    files.push({
      path: path.join("\t"),
      added: Number(added) || 0,
      removed: Number(removed) || 0,
      status: "modified",
    });
  }
  for (const path of untracked.split("\n")) {
    if (path) files.push({ path, added: 0, removed: 0, status: "new" });
  }
  return {
    files: files.slice(0, 500),
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
  };
}
