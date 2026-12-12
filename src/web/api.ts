import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { describeCall, type AgentSession } from "../app/session.js";
import { isPermissionMode } from "../agent/permissions.js";
import { ModelError } from "../model/index.js";
import { controlRun } from "../orchestrator/control.js";
import type { Orchestrator, OrchestratorOptions } from "../orchestrator/orchestrator.js";
import type { Planned } from "../orchestrator/planner.js";
import { AUTONOMY, type Autonomy, type Question } from "../orchestrator/policy.js";
import { describeReplan, type ReplanProposal } from "../orchestrator/replan.js";
import type { Route } from "../orchestrator/router.js";
import { liveness } from "../orchestrator/supervisor.js";
import { describeReport } from "../orchestrator/telemetry.js";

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
}

/** A provider as the browser sees it. */
export interface WebProvider {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly ready: boolean;
  readonly detail: string;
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

export interface WebApiOptions {
  /** The chat session, started on first use. */
  readonly session: () => Promise<AgentSession>;
  /** An orchestrator for the project, with these settings and callbacks. */
  readonly orchestrator: (
    settings: WebRunSettings,
    extra: Partial<OrchestratorOptions>,
  ) => Promise<Orchestrator>;
  /** The providers and their switches; without it, none are listed. */
  readonly providers?: {
    list(): Promise<readonly WebProvider[]>;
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

  #publish(type: string, data: Record<string, unknown>): void {
    const event: WebEvent = { id: ++this.#seq, type, data };
    this.#backlog.push(event);
    const keep = this.#options.backlog ?? 500;
    if (this.#backlog.length > keep) this.#backlog.splice(0, this.#backlog.length - keep);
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
    this.#session ??= this.#options.session().then((session) => {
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
    });
    return this.#session;
  }

  async #state(): Promise<ApiAnswer> {
    const session = await this.#chat();
    return ok({
      project: session.memory.project.name,
      path: session.memory.project.path,
      branch: session.memory.project.path
        ? (await git(session.memory.project.path, ["branch", "--show-current"])) || null
        : null,
      provider: { id: session.provider.id, name: session.provider.name },
      model: session.model,
      effort: session.effort ?? null,
      efforts: session.provider.efforts(session.model),
      permissions: { mode: session.permissionMode, scope: session.permissionScope },
      busy: this.#turn !== undefined,
      turn: this.#turn?.id ?? null,
      running: this.#running?.runId ?? null,
      approvals: this.approvals(),
      conversation: {
        id: session.conversation.id,
        title: session.conversation.title,
        entries: session.conversation.entries,
      },
      session: {
        turns: session.turns,
        usage: session.usage,
        context: session.context ?? null,
      },
      lastEvent: this.#seq,
    });
  }

  async #send(body: Record<string, unknown>): Promise<ApiAnswer> {
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (text === "") return fail(400, 'Send the message as JSON: {"text": "…"}.');
    if (text.length > MAX_TEXT) return fail(413, "That message is too long.");
    if (this.#turn) return fail(409, "A message is being answered: wait, or cancel it.");
    const session = await this.#chat();
    const id = randomUUID();
    const controller = new AbortController();
    this.#publish("turn_started", { turn: id, text });
    const done = session
      .send(text, {
        signal: controller.signal,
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
          this.#publish("turn_ended", { turn: id, text: turn.result.text });
        },
        (error: unknown) => {
          const cancelled =
            controller.signal.aborted ||
            (error instanceof ModelError && error.kind === "cancelled");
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
    this.#reader ??= this.#options.orchestrator({}, {});
    return (await this.#reader).store;
  }

  /** An orchestrator whose changes and questions reach the browser. */
  #runner(settings: WebRunSettings, runId: () => string | undefined): Promise<Orchestrator> {
    return this.#options.orchestrator(settings, {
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
    });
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
        if (!reading && b === "cancel" && !c) {
          if (!this.#turn) return ok({ cancelled: false });
          this.#turn.controller.abort();
          return ok({ cancelled: true });
        }
        break;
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
        if (reading && !b) return ok({ sessions: session.conversations() });
        if (this.#turn && !reading)
          return fail(409, "A message is being answered: wait, or cancel it.");
        if (!reading && b === "new" && !c) {
          await session.newConversation();
          return ok({ conversation: session.conversation.id });
        }
        if (!reading && b && c === "resume" && !d) {
          const resumed = await session.resume(b);
          return resumed ? ok({ conversation: resumed.id }) : fail(404, "No such conversation.");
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
        const session = await this.#chat();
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
    if (body.model !== undefined) {
      if (typeof body.model !== "string" || body.model.trim() === "") {
        return fail(400, 'Name a model: {"model": "…"}.');
      }
      await session.setModel(body.model.trim());
    }
    if (body.effort !== undefined) {
      if (
        typeof body.effort !== "string" ||
        !session.provider.efforts(session.model).includes(body.effort)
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
  const out: { mode?: Autonomy; workers?: number; review?: boolean; leader?: string } = {};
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
    if (typeof v.leader !== "string" || !/^[\w.-]+(\/[\w.:-]+)?$/.test(v.leader)) {
      return "leader is provider or provider/model";
    }
    out.leader = v.leader;
  }
  return out;
}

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
