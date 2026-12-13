import { describe, expect, it } from "vitest";
import {
  apply,
  fromState,
  LIVE_KEPT,
  type ServerEvent,
  type ServerState,
  type View,
} from "../../ui/src/conversation.js";

const state: ServerState = {
  project: "shop",
  provider: { id: "fake", name: "Fake" },
  model: "mid",
  effort: null,
  permissions: { mode: "ask", scope: "agent" },
  busy: false,
  turn: null,
  approvals: [],
  conversation: {
    id: "c1",
    entries: [
      { kind: "user", text: "Read it" },
      { kind: "tool", text: "read_file a.txt\nhello", failed: false },
      { kind: "tool", text: "write_file b.txt", failed: true },
      { kind: "assistant", text: "It says hello." },
    ],
  },
  lastEvent: 10,
};

let id = 10;
const ev = (type: string, data: Record<string, unknown>): ServerEvent => ({ id: ++id, type, data });
const run = (view: View, events: ServerEvent[]) => events.reduce(apply, view);

describe("the conversation view", () => {
  it("shows a saved conversation: each tool's call, its result, and whether it failed", () => {
    const view = fromState(state);
    expect(view.items).toEqual([
      { kind: "user", key: "saved-0", text: "Read it" },
      {
        kind: "tool",
        key: "saved-1",
        action: "read_file a.txt",
        result: "hello",
        failed: false,
        pending: false,
      },
      { kind: "tool", key: "saved-2", action: "write_file b.txt", failed: true, pending: false },
      { kind: "assistant", key: "saved-3", text: "It says hello.", streaming: false },
    ]);
    expect(view.lastEvent).toBe(10);
  });

  it("streams a turn: text joined, ended by a tool call, the result matched in its own turn", () => {
    id = 10;
    const view = run(fromState({ ...state, conversation: { id: "c", entries: [] } }), [
      ev("turn_started", { turn: "t1", text: "Go" }),
      ev("text", { turn: "t1", text: "Let me " }),
      ev("text", { turn: "t1", text: "look." }),
      ev("tool_call", { turn: "t1", call: "call-1", action: "read_file a.txt" }),
      ev("tool_result", { turn: "t1", call: "call-1", content: "A", error: false }),
      ev("text", { turn: "t1", text: "Done." }),
      ev("turn_ended", { turn: "t1", text: "Let me look.Done." }),
      ev("turn_started", { turn: "t2", text: "Again" }),
      // The same call id in another turn is another call.
      ev("tool_call", { turn: "t2", call: "call-1", action: "read_file b.txt" }),
    ]);
    expect(
      view.items.map((i) =>
        i.kind === "tool"
          ? [i.kind, i.action, i.pending, i.result]
          : [i.kind, "text" in i ? i.text : ""],
      ),
    ).toEqual([
      ["user", "Go"],
      ["assistant", "Let me look."],
      ["tool", "read_file a.txt", false, "A"],
      ["assistant", "Done."],
      ["user", "Again"],
      ["tool", "read_file b.txt", true, undefined],
    ]);
    expect(view.items.some((i) => i.kind === "assistant" && i.streaming)).toBe(false);
    expect(view.busy).toBe(true);
    expect(view.turn).toBe("t2");
  });

  it("skips an event it already has: a reconnect may send it again", () => {
    id = 10;
    const once = ev("turn_started", { turn: "t1", text: "Go" });
    const text = ev("text", { turn: "t1", text: "Hi" });
    const view = run(fromState(state), [once, text, once, text]);
    expect(view.items.filter((i) => i.kind === "user").length).toBe(2);
    expect(view.items.at(-1)).toMatchObject({ kind: "assistant", text: "Hi" });
    // And what the state already held is not applied again either.
    expect(
      apply(fromState(state), { id: 10, type: "turn_started", data: { turn: "x" } }).items,
    ).toHaveLength(4);
  });

  it("a stopped turn says so; nothing of it keeps waiting", () => {
    id = 10;
    const view = run(fromState({ ...state, conversation: { id: "c", entries: [] } }), [
      ev("turn_started", { turn: "t1", text: "Go" }),
      ev("tool_call", { turn: "t1", call: "c", action: "run_command npm test" }),
      ev("turn_failed", { turn: "t1", cancelled: true, error: "Cancelled." }),
      ev("turn_started", { turn: "t2", text: "Go" }),
      ev("turn_failed", { turn: "t2", cancelled: false, error: "The model is unavailable" }),
    ]);
    expect(view.items.some((i) => i.kind === "tool" && i.pending)).toBe(false);
    expect(view.items.filter((i) => i.kind === "notice")).toEqual([
      { kind: "notice", key: "t1:failed", text: "Stopped.", tone: "info" },
      { kind: "notice", key: "t2:failed", text: "The model is unavailable", tone: "error" },
    ]);
    expect(view.busy).toBe(false);
  });

  it("keeps each question once, until it is answered", () => {
    id = 10;
    const question = { id: "q1", kind: "tool", action: "write_file x", reason: "it writes a file" };
    const asked = run(fromState(state), [ev("approval", question), ev("approval", question)]);
    expect(asked.approvals).toEqual([question]);
    expect(run(asked, [ev("approval_answered", { id: "q1", allow: true })]).approvals).toEqual([]);
  });

  it("shows a running command's output as it comes, and its input while it reads", () => {
    id = 10;
    const start = fromState({ ...state, conversation: { id: "c", entries: [] } });
    const running = run(start, [
      ev("turn_started", { turn: "t1", text: "Install" }),
      ev("tool_call", { turn: "t1", call: "c1", action: "run_command npm install" }),
      ev("tool_output", { turn: "t1", call: "c1", text: "added 1 package\n" }),
      ev("tool_input", { turn: "t1", call: "c1", open: true }),
      ev("tool_output", { turn: "t1", call: "c1", text: "Proceed? " }),
    ]);
    expect(running.items.at(-1)).toMatchObject({
      kind: "tool",
      call: "c1",
      live: "added 1 package\nProceed? ",
      input: true,
      pending: true,
    });
    const done = run(running, [
      ev("tool_result", { turn: "t1", call: "c1", content: "Exit code 0", error: false }),
    ]);
    expect(done.items.at(-1)).toEqual({
      kind: "tool",
      key: "t1:c1",
      action: "run_command npm install",
      result: "Exit code 0",
      failed: false,
      pending: false,
    });
    // A long output keeps its end.
    const long = run(start, [
      ev("turn_started", { turn: "t2", text: "Go" }),
      ev("tool_call", { turn: "t2", call: "c2", action: "run_command x" }),
      ev("tool_output", { turn: "t2", call: "c2", text: "a".repeat(LIVE_KEPT) }),
      ev("tool_output", { turn: "t2", call: "c2", text: "END" }),
    ]).items.at(-1);
    expect(long?.kind === "tool" && long.live?.length).toBe(LIVE_KEPT);
    expect(long?.kind === "tool" && long.live?.endsWith("END")).toBe(true);
  });
});
