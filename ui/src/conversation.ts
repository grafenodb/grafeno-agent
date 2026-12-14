/**
 * What the conversation view shows, built from the server's state and kept
 * up to date by its events. Pure: no fetch, no DOM, so it is tested alone.
 */

export interface Approval {
  readonly id: string;
  readonly kind: "tool" | "run";
  readonly action: string;
  readonly reason: string;
  readonly tool?: string;
  readonly detail?: string;
  readonly turn?: string;
  readonly run?: string;
}

export type Item =
  | {
      readonly kind: "user";
      readonly key: string;
      readonly text: string;
      /** Files attached to the message. */
      readonly files?: readonly FileRef[];
    }
  | {
      readonly kind: "assistant";
      readonly key: string;
      readonly text: string;
      readonly turn?: string;
      readonly streaming: boolean;
    }
  | {
      readonly kind: "tool";
      readonly key: string;
      readonly action: string;
      readonly result?: string;
      readonly failed: boolean;
      readonly pending: boolean;
      /** The call's id, while it runs (to write to its input). */
      readonly call?: string;
      /** Its output so far, while it runs (the end of it, when long). */
      readonly live?: string;
      /** It reads its input: the person may write to it. */
      readonly input?: boolean;
    }
  | {
      readonly kind: "notice";
      readonly key: string;
      readonly text: string;
      readonly tone: "info" | "error";
    };

/** A file attached to a message: its name (in the conversation's files) and kind. */
export interface FileRef {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

export interface Entry {
  readonly kind: "user" | "assistant" | "tool" | "notice";
  readonly text: string;
  readonly failed?: boolean;
  readonly files?: readonly FileRef[];
}

function filesOf(value: unknown): readonly FileRef[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return value.filter(
    (f): f is FileRef =>
      typeof f === "object" &&
      f !== null &&
      typeof (f as FileRef).name === "string" &&
      typeof (f as FileRef).type === "string",
  );
}

/** What `GET /api/state` answers, as far as this view needs it. */
export interface ServerState {
  readonly project: string;
  /** The server keeps conversations outside any project apart (in a folder of its own). */
  readonly home?: boolean;
  /** The open conversation is in a project (false: outside any). */
  readonly inProject?: boolean;
  /** The project's folder, and its git branch when it has one. */
  readonly path?: string;
  readonly branch?: string | null;
  readonly gitRoot?: string | null;
  readonly mode?: {
    readonly auto: boolean;
    readonly members: readonly string[];
    readonly models: Readonly<Record<string, readonly string[]>>;
  };
  readonly efforts?: readonly string[];
  readonly session?: {
    readonly turns: number;
    /** Turns of the open conversation (older servers: absent). */
    readonly conversationTurns?: number;
    readonly context: { readonly used: number; readonly window?: number } | null;
  };
  readonly provider: { readonly id: string; readonly name: string };
  readonly model: string;
  readonly effort: string | null;
  readonly permissions: { readonly mode: string; readonly scope: string };
  readonly busy: boolean;
  readonly turn: string | null;
  readonly approvals: readonly Approval[];
  readonly conversation: {
    readonly id: string;
    readonly title?: string;
    readonly entries: readonly Entry[];
  };
  readonly lastEvent: number;
}

export interface View {
  readonly items: readonly Item[];
  readonly approvals: readonly Approval[];
  readonly busy: boolean;
  readonly turn: string | null;
  /** The last event applied: replayed ones at or before it are skipped. */
  readonly lastEvent: number;
}

export interface ServerEvent {
  readonly id: number;
  readonly type: string;
  readonly data: Record<string, unknown>;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The view of a conversation as the server keeps it (on load, or after a reload). */
export function fromState(state: ServerState): View {
  const items = state.conversation.entries.map((entry, i): Item => {
    const key = `saved-${String(i)}`;
    switch (entry.kind) {
      case "user":
        return entry.files?.length
          ? { kind: "user", key, text: entry.text, files: entry.files }
          : { kind: "user", key, text: entry.text };
      case "assistant":
        return { kind: "assistant", key, text: entry.text, streaming: false };
      case "tool": {
        const at = entry.text.indexOf("\n");
        return {
          kind: "tool",
          key,
          action: at < 0 ? entry.text : entry.text.slice(0, at),
          ...(at < 0 ? {} : { result: entry.text.slice(at + 1) }),
          failed: entry.failed === true,
          pending: false,
        };
      }
      case "notice":
        return { kind: "notice", key, text: entry.text, tone: "info" };
    }
  });
  return {
    items,
    approvals: state.approvals,
    busy: state.busy,
    turn: state.turn,
    lastEvent: state.lastEvent,
  };
}

/** How much of a running command's output the page keeps: its end. */
export const LIVE_KEPT = 20_000;

/** The view after one event from the server. */
export function apply(view: View, event: ServerEvent): View {
  if (event.id <= view.lastEvent) return view;
  const next = { ...view, lastEvent: event.id };
  const d = event.data;
  const turn = text(d.turn);
  switch (event.type) {
    case "turn_started":
      return {
        ...next,
        busy: true,
        turn,
        items: [
          ...view.items,
          {
            kind: "user",
            key: `${turn}:user`,
            text: text(d.text),
            ...((files) => (files ? { files } : {}))(filesOf(d.files)),
          },
        ],
      };
    case "text": {
      const last = view.items.at(-1);
      if (last?.kind === "assistant" && last.streaming && last.turn === turn) {
        return {
          ...next,
          items: [...view.items.slice(0, -1), { ...last, text: last.text + text(d.text) }],
        };
      }
      return {
        ...next,
        items: [
          ...view.items,
          {
            kind: "assistant",
            key: `${turn}:text:${String(event.id)}`,
            text: text(d.text),
            turn,
            streaming: true,
          },
        ],
      };
    }
    case "tool_call":
      return {
        ...next,
        items: [
          ...end(view.items, turn),
          {
            kind: "tool",
            key: `${turn}:${text(d.call)}`,
            action: text(d.action),
            failed: false,
            pending: true,
            call: text(d.call),
          },
        ],
      };
    case "tool_result": {
      const key = `${turn}:${text(d.call)}`;
      return {
        ...next,
        items: view.items.map((item) =>
          item.kind === "tool" && item.key === key
            ? {
                kind: "tool",
                key: item.key,
                action: item.action,
                result: text(d.content),
                failed: d.error === true,
                pending: false,
              }
            : item,
        ),
      };
    }
    case "tool_output":
    case "tool_input": {
      const key = `${turn}:${text(d.call)}`;
      return {
        ...next,
        items: view.items.map((item) => {
          if (item.kind !== "tool" || item.key !== key || !item.pending) return item;
          if (event.type === "tool_input") return { ...item, input: d.open === true };
          const live = (item.live ?? "") + text(d.text);
          return { ...item, live: live.length > LIVE_KEPT ? live.slice(-LIVE_KEPT) : live };
        }),
      };
    }
    case "turn_ended":
      return { ...next, busy: false, turn: null, items: settle(view.items, turn) };
    case "turn_failed":
      return {
        ...next,
        busy: false,
        turn: null,
        items: [
          ...settle(view.items, turn),
          {
            kind: "notice",
            key: `${turn}:failed`,
            text: d.cancelled === true ? "Stopped." : text(d.error) || "The message failed.",
            tone: d.cancelled === true ? "info" : "error",
          },
        ],
      };
    case "approval": {
      const approval = d as unknown as Approval;
      if (view.approvals.some((a) => a.id === approval.id)) return next;
      return { ...next, approvals: [...view.approvals, approval] };
    }
    case "approval_answered":
      return { ...next, approvals: view.approvals.filter((a) => a.id !== text(d.id)) };
    default:
      return next;
  }
}

/** Text written before a tool call is done streaming. */
function end(items: readonly Item[], turn: string): Item[] {
  return items.map((item) =>
    item.kind === "assistant" && item.turn === turn && item.streaming
      ? { ...item, streaming: false }
      : item,
  );
}

/** A turn over: nothing of it streams or waits any more. */
function settle(items: readonly Item[], turn: string): Item[] {
  return end(items, turn).map((item) =>
    item.kind === "tool" && item.pending && item.key.startsWith(`${turn}:`)
      ? { ...item, pending: false, input: false }
      : item,
  );
}

/** How a permission mode is named, as the terminal names it. */
export const PERMISSION_LABELS: Readonly<Record<string, string>> = {
  ask: "Ask",
  auto: "Automatic",
  skip: "Skip permissions",
};
