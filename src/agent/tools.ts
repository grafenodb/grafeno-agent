import type {
  JsonSchema,
  ToolCall,
  ToolHost,
  ToolImage,
  ToolOutcome,
  ToolSpec,
} from "../model/index.js";
import { validate } from "./validate.js";

/** What a tool sees when it runs. */
export interface ToolContext {
  readonly signal: AbortSignal;
  /** Output as it comes, for someone watching the call live; absent when nobody is. */
  readonly output?: (chunk: string) => void;
  /**
   * Hands the watcher a way to write to what the call runs (its standard
   * input), then `undefined` when that ends. Absent when nobody watches: then
   * the call gets no input at all.
   */
  readonly stdin?: (writer: StdinWriter | undefined) => void;
}

/** Writing to a running command's standard input. */
export interface StdinWriter {
  write(text: string): void;
  /** Closes it: the command reads the end of its input. */
  end(): void;
}

/** Someone watching one call as it runs: told its output, given its input. */
export interface LiveCall {
  output(chunk: string): void;
  stdin(writer: StdinWriter | undefined): void;
}

/** Asked at each call whether someone watches it live (the web does). */
export type LiveWatcher = (call: ToolCall) => LiveCall | undefined;

/**
 * What may happen with one call:
 * - `free`: it runs;
 * - `ask`: it runs only if the user allows this call;
 * - `never`: it does not run, whatever anyone says.
 */
export type Permission = "free" | "ask" | "never";

export interface PermissionDecision {
  readonly permission: Permission;
  /** Why, in a few words: shown to the user when asked, and to the model when refused. */
  readonly reason?: string;
}

/** A tool of the agent: what the model is told, and what runs. */
export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  /** Whether it changes anything outside the agent's own memory. */
  readonly writes: boolean;
  /**
   * A tool for a kind of work only some conversations need (making
   * documents): offered once the model loads its group with load_tools, so
   * a conversation that never needs it never spends tokens on it.
   */
  readonly group?: string;
  /**
   * The permission for this call. Default: `ask` for a tool that writes,
   * `free` for one that only reads.
   */
  permission?(input: Record<string, unknown>): PermissionDecision;
  /** The call in a few lines, for the user deciding whether to allow it. */
  describe?(input: Record<string, unknown>): string;
  run(input: Record<string, unknown>, context: ToolContext): Promise<ToolReply> | ToolReply;
}

/** What a tool returns: text, or text with images for the model to see. */
export type ToolReply = string | { readonly text: string; readonly images: readonly ToolImage[] };

/**
 * Decides whether a call that needs permission may run. It is asked before
 * every such call; without one, those calls never run.
 */
export type Approver = (
  call: ToolCall,
  tool: Tool,
  decision: PermissionDecision,
) => Promise<boolean> | boolean;

export interface ToolRegistryOptions {
  /** Secrets that must never reach the model: replaced in every tool's output. */
  readonly redact?: readonly string[];
  /**
   * The longest a tool's result may be, in characters, for any tool (phase
   * D2): longer ones keep their start and end. Default: 100,000. Tools that
   * cut their own output sooner (commands, files) are not changed.
   */
  readonly maxResultChars?: number;
  /** Who watches calls as they run, with the same secrets kept out. */
  readonly live?: LiveWatcher;
}

/** The default cap on any tool's result. */
export const MAX_RESULT_CHARS = 100_000;

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The permission of a call, by the tool's own rule or its kind. */
export function permissionOf(tool: Tool, input: Record<string, unknown>): PermissionDecision {
  return tool.permission?.(input) ?? { permission: tool.writes ? "ask" : "free" };
}

const spec = ({ name, description, inputSchema, writes }: Tool): ToolSpec => ({
  name,
  description,
  inputSchema,
  writes,
});

/**
 * The agent's tools, as the model's `ToolHost`: it checks each call's
 * arguments and permission, asks the user when the call needs it, keeps
 * the agent's secrets out of what tools return, and turns a tool's failure
 * into an error the model reads, never a crash of the turn.
 */
export class ToolRegistry implements ToolHost {
  readonly #tools = new Map<string, Tool>();
  readonly #redact: readonly string[];
  readonly #maxResult: number;
  readonly #live: LiveWatcher | undefined;

  constructor(
    tools: readonly Tool[] = [],
    private readonly approve?: Approver,
    options: ToolRegistryOptions = {},
  ) {
    this.#redact = (options.redact ?? []).filter((secret) => secret.length >= 8);
    this.#maxResult = options.maxResultChars ?? MAX_RESULT_CHARS;
    this.#live = options.live;
    for (const tool of tools) this.add(tool);
  }

  add(tool: Tool): this {
    if (!NAME.test(tool.name)) throw new Error(`Invalid tool name: ${tool.name}`);
    if (this.#tools.has(tool.name)) throw new Error(`Tool already registered: ${tool.name}`);
    if (tool.inputSchema.type !== "object") {
      throw new Error(`Tool ${tool.name}: its input schema must be an object`);
    }
    this.#tools.set(tool.name, tool);
    return this;
  }

  get(name: string): Tool | undefined {
    return this.#tools.get(name);
  }

  /** What each group of tools is for, said by load_tools. */
  static readonly GROUPS: Readonly<Record<string, string>> = {
    documents: "make Word documents and Excel workbooks",
    memory: "more memory tools",
    browser: "a browser on the person's screen, to test a web page end to end",
  };

  readonly #loaded = new Set<string>();

  /** The tools offered now: those of no group, and of the groups loaded; load_tools while any wait. */
  get tools(): ToolSpec[] {
    const offered = [...this.#tools.values()].filter(
      (t) => t.group === undefined || this.#loaded.has(t.group),
    );
    const waiting = this.#waiting();
    return [...offered.map(spec), ...(waiting.length > 0 ? [spec(this.#loadTool(waiting))] : [])];
  }

  /**
   * Every tool, groups and all: for a model run by another program, which
   * reads the list once (an MCP client) and defers what it does not need itself.
   */
  get everyTool(): ToolSpec[] {
    return [...this.#tools.values()].map(spec);
  }

  /** The groups with tools not offered yet. */
  #waiting(): string[] {
    return [
      ...new Set(
        [...this.#tools.values()]
          .map((t) => t.group)
          .filter((g): g is string => g !== undefined && !this.#loaded.has(g)),
      ),
    ];
  }

  #loadTool(waiting: readonly string[]): Tool {
    return {
      name: "load_tools",
      description: `Loads tools for a kind of work, offered from your next step: ${waiting
        .map(
          (g) =>
            `"${g}" (${ToolRegistry.GROUPS[g] ?? "more tools"}: ${[...this.#tools.values()]
              .filter((t) => t.group === g)
              .map((t) => t.name)
              .join(", ")})`,
        )
        .join("; ")}. Load a group only when the task needs it.`,
      inputSchema: {
        type: "object",
        properties: { group: { type: "string", enum: [...waiting] } },
        required: ["group"],
        additionalProperties: false,
      },
      writes: false,
      run: (input) => {
        const group = typeof input.group === "string" ? input.group : "";
        const names = [...this.#tools.values()].filter((t) => t.group === group).map((t) => t.name);
        if (names.length === 0) return `There is no group named ${group}.`;
        this.#loaded.add(group);
        return `Loaded: ${names.join(", ")}. Call ${names.length === 1 ? "it" : "them"} from your next step.`;
      },
    };
  }

  async call(call: ToolCall, signal: AbortSignal): Promise<ToolOutcome> {
    if (call.name === "load_tools" && !this.#tools.has("load_tools")) {
      const reply = await this.#loadTool(this.#waiting()).run(call.input, { signal });
      return { content: typeof reply === "string" ? reply : reply.text };
    }
    const tool = this.#tools.get(call.name);
    // A tool of a group not loaded yet, called by its name: it is loaded with it.
    if (tool?.group !== undefined) this.#loaded.add(tool.group);
    if (!tool) return { content: `There is no tool named ${call.name}.`, isError: true };

    const problems = validate(call.input, tool.inputSchema);
    if (problems.length > 0) {
      return { content: `Invalid arguments: ${problems.join("; ")}.`, isError: true };
    }

    const decision = permissionOf(tool, call.input);
    if (decision.permission === "never") {
      return {
        content: `Not allowed: ${decision.reason ?? `${call.name} may not do this`}. Do not try another way around it.`,
        isError: true,
      };
    }
    if (decision.permission === "ask") {
      const allowed = this.approve ? await this.approve(call, tool, decision) : false;
      if (!allowed) {
        return {
          content: `The user did not allow ${call.name} to run. Do not try it again unless they ask.`,
          isError: true,
        };
      }
    }

    if (signal.aborted) return { content: "The turn was cancelled.", isError: true };
    try {
      const watch = this.#live?.(call);
      const reply = await tool.run(
        call.input,
        watch
          ? {
              signal,
              output: this.#stream(watch),
              stdin: (writer) => {
                watch.stdin(writer);
              },
            }
          : { signal },
      );
      if (typeof reply === "string") return { content: this.#clean(reply) };
      return {
        content: this.#clean(reply.text),
        ...(reply.images.length > 0 ? { images: reply.images } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { content: this.#clean(`${call.name} failed: ${message}`), isError: true };
    }
  }

  /**
   * Live output with the secrets out. A chunk may end in the first part of
   * a secret, so that part waits for the next chunk before it is shown.
   */
  #stream(watch: LiveCall): (chunk: string) => void {
    let held = "";
    return (chunk) => {
      const text = held + chunk;
      const keep = secretStart(text, this.#redact);
      held = text.slice(text.length - keep);
      const ready = text.slice(0, text.length - keep);
      if (ready !== "") watch.output(this.#redacted(ready));
    };
  }

  #redacted(text: string): string {
    let clean = text;
    for (const secret of this.#redact) clean = clean.split(secret).join("[secret removed]");
    return clean;
  }

  #clean(text: string): string {
    let clean = this.#redacted(text);
    if (clean.length > this.#maxResult) {
      const half = Math.floor(this.#maxResult / 2);
      clean = `${clean.slice(0, half)}\n... (${String(clean.length - this.#maxResult)} characters left out: ask for less) ...\n${clean.slice(-half)}`;
    }
    return clean;
  }
}

/** How many characters at the end of `text` could be the start of a secret. */
export function secretStart(text: string, secrets: readonly string[]): number {
  let longest = 0;
  for (const secret of secrets) {
    for (let length = Math.min(secret.length - 1, text.length); length > longest; length--) {
      if (secret.startsWith(text.slice(text.length - length))) {
        longest = length;
        break;
      }
    }
  }
  return longest;
}
