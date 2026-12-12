import { useCallback, useEffect, useReducer, useRef, useState, type KeyboardEvent } from "react";
import { ApiError, get, pairFromAddress, post } from "./api.js";
import { Memory } from "./Memory.js";
import { Providers } from "./Providers.js";
import { Runs } from "./Runs.js";
import {
  apply,
  fromState,
  PERMISSION_LABELS,
  type Approval,
  type Item,
  type ServerEvent,
  type ServerState,
  type View,
} from "./conversation.js";

/** Every kind of event the conversation view listens to. */
const EVENTS = [
  "turn_started",
  "text",
  "tool_call",
  "tool_result",
  "turn_ended",
  "turn_failed",
  "approval",
  "approval_answered",
] as const;

/** What a run's view listens to: any of these, and it reads the run again. */
const RUN_EVENTS = [
  "run",
  "task",
  "run_started",
  "run_ended",
  "run_resumed",
  "replanned",
  "delivered",
] as const;

const SECTIONS = [
  ["conversation", "Conversation"],
  ["runs", "Runs"],
  ["providers", "Providers"],
  ["memory", "Memory"],
] as const;
type Section = (typeof SECTIONS)[number][0];

type Phase =
  | { readonly kind: "loading" }
  | { readonly kind: "unpaired"; readonly refused: boolean }
  | { readonly kind: "ready"; readonly state: ServerState }
  | { readonly kind: "error"; readonly message: string };

type Action =
  | { readonly type: "reset"; readonly view: View }
  | { readonly type: "event"; readonly event: ServerEvent };

const EMPTY: View = { items: [], approvals: [], busy: false, turn: null, lastEvent: 0 };

function reduce(view: View, action: Action): View {
  return action.type === "reset" ? action.view : apply(view, action.event);
}

export function App() {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [view, dispatch] = useReducer(reduce, EMPTY);
  const [connected, setConnected] = useState(true);
  const [problem, setProblem] = useState<string | undefined>();
  const [runTick, setRunTick] = useState(0);

  const load = useCallback(async () => {
    const paired = await pairFromAddress();
    try {
      const state = await get<ServerState>("/api/state");
      dispatch({ type: "reset", view: fromState(state) });
      setPhase({ kind: "ready", state });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setPhase({ kind: "unpaired", refused: paired === "refused" });
      } else {
        setPhase({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }, []);

  useEffect(() => {
    void load();
    // A pairing link opened in a tab already on the page changes only its fragment.
    const again = () => void load();
    window.addEventListener("hashchange", again);
    return () => {
      window.removeEventListener("hashchange", again);
    };
  }, [load]);

  const lastEvent = phase.kind === "ready" ? phase.state.lastEvent : undefined;
  useEffect(() => {
    if (lastEvent === undefined) return;
    // From the state's last event; the browser sends the last one it got when it reconnects.
    const source = new EventSource(`/api/events?after=${String(lastEvent)}`);
    for (const type of EVENTS) {
      source.addEventListener(type, (message) => {
        const event = message as MessageEvent<string>;
        dispatch({
          type: "event",
          event: {
            id: Number(event.lastEventId),
            type,
            data: JSON.parse(event.data) as Record<string, unknown>,
          },
        });
      });
    }
    for (const type of RUN_EVENTS) {
      source.addEventListener(type, () => {
        setRunTick((tick) => tick + 1);
      });
    }
    source.addEventListener("open", () => {
      setConnected(true);
    });
    source.addEventListener("error", () => {
      setConnected(false);
    });
    return () => {
      source.close();
    };
  }, [lastEvent]);

  const act = useCallback(async (run: () => Promise<unknown>) => {
    setProblem(undefined);
    try {
      await run();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  }, []);

  if (phase.kind === "loading") {
    return (
      <main className="center">
        <p role="status">Connecting to the agent…</p>
      </main>
    );
  }
  if (phase.kind === "unpaired") {
    return (
      <main className="center">
        <h1>Grafeno Agent</h1>
        <p role="status">
          {phase.refused
            ? "That pairing link was used, expired, or is wrong."
            : "This browser is not paired with the agent on this computer."}
        </p>
        <p>
          Run <code>grafeno-agent web</code> in a terminal and open the link it gives, once.
        </p>
      </main>
    );
  }
  if (phase.kind === "error") {
    return (
      <main className="center">
        <h1>Grafeno Agent</h1>
        <p role="alert">The agent did not answer: {phase.message}</p>
        <p>
          Is <code>grafeno-agent web</code> still running?
        </p>
      </main>
    );
  }

  return (
    <Conversation
      state={phase.state}
      view={view}
      connected={connected}
      problem={problem}
      act={act}
      reload={load}
      runTick={runTick}
    />
  );
}

function Conversation(props: {
  state: ServerState;
  view: View;
  connected: boolean;
  problem: string | undefined;
  act: (run: () => Promise<unknown>) => Promise<void>;
  reload: () => Promise<void>;
  runTick: number;
}) {
  const { state, view, connected, problem, act, reload, runTick } = props;
  const [section, setSection] = useState<Section>("conversation");
  const [mode, setMode] = useState(
    state.permissions.scope === "agent" ? "" : state.permissions.mode,
  );
  const composer = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLLIElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [view.items]);

  const status = !connected
    ? "The connection to the agent was lost: reconnecting…"
    : view.approvals.length > 0
      ? "Waiting for your answer."
      : view.busy
        ? "The agent is answering…"
        : "";

  const changeMode = (value: string) => {
    setMode(value);
    void act(() => post("/api/permissions", { mode: value === "" ? null : value }));
  };

  return (
    <div className="app">
      <header className="bar">
        <h1>Grafeno Agent</h1>
        <nav aria-label="Views" className="views">
          {SECTIONS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-current={section === id ? "page" : undefined}
              onClick={() => {
                setSection(id);
              }}
            >
              {label}
              {id === "runs" && view.approvals.some((a) => a.kind === "run") ? " •" : ""}
            </button>
          ))}
        </nav>
        <p className="where">
          <span title="Project">{state.project}</span>
          <span aria-hidden="true"> · </span>
          <span title="Model">
            {state.provider.name}, {state.model}
            {state.effort ? ` (${state.effort})` : ""}
          </span>
        </p>
        {section === "conversation" && (
          <>
            <label className="mode">
              Permissions
              <select
                value={mode}
                onChange={(e) => {
                  changeMode(e.target.value);
                }}
              >
                <option value="">Agent default</option>
                {Object.entries(PERMISSION_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={view.busy}
              onClick={() => {
                void act(async () => {
                  await post("/api/sessions/new");
                  await reload();
                });
              }}
            >
              New conversation
            </button>
          </>
        )}
      </header>

      {section === "runs" && (
        <main className="page">
          <Runs tick={runTick} act={act} />
        </main>
      )}
      {section === "providers" && (
        <main className="page">
          <Providers act={act} />
        </main>
      )}
      {section === "memory" && (
        <main className="page">
          <Memory act={act} />
        </main>
      )}
      {section === "conversation" && (
        <main className="conversation">
          <ol className="log" role="log" aria-label="Conversation" aria-live="polite">
            {view.items.length === 0 && (
              <li className="empty">Write what you want done in {state.project}.</li>
            )}
            {view.items.map((item) => (
              <Message key={item.key} item={item} />
            ))}
            <li ref={end} className="end" aria-hidden="true" />
          </ol>
        </main>
      )}

      <footer className="bottom">
        {view.approvals.map((approval, i) => (
          <ApprovalCard
            key={approval.id}
            approval={approval}
            focus={i === 0}
            answer={(allow) => {
              void act(() => post(`/api/approvals/${encodeURIComponent(approval.id)}`, { allow }));
              if (section === "conversation") composer.current?.focus();
            }}
          />
        ))}
        <p className="status" role="status">
          {status}
        </p>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        {section === "conversation" && (
          <Composer
            inputRef={composer}
            busy={view.busy}
            send={(text) => act(() => post("/api/chat", { text }))}
            stop={() => {
              void act(() => post("/api/chat/cancel"));
            }}
          />
        )}
      </footer>
    </div>
  );
}

function Message({ item }: { item: Item }) {
  switch (item.kind) {
    case "user":
      return (
        <li className="message user">
          <span className="who">You</span>
          <p>{item.text}</p>
        </li>
      );
    case "assistant":
      return (
        <li className="message assistant" aria-busy={item.streaming}>
          <span className="who">Agent</span>
          {/* A reply after a tool call often starts with blank lines. */}
          <p>{item.text.trimStart()}</p>
        </li>
      );
    case "tool":
      return (
        <li className={`tool${item.failed ? " failed" : ""}`}>
          <details>
            <summary>
              <span className="state">
                {item.pending ? "Running" : item.failed ? "Failed" : "Done"}
              </span>{" "}
              {item.action}
            </summary>
            {item.result !== undefined && <pre>{item.result}</pre>}
          </details>
        </li>
      );
    case "notice":
      return <li className={`notice ${item.tone}`}>{item.text}</li>;
  }
}

function ApprovalCard(props: {
  approval: Approval;
  focus: boolean;
  answer: (allow: boolean) => void;
}) {
  const { approval, focus, answer } = props;
  const heading = useRef<HTMLHeadingElement>(null);
  const id = `approval-${approval.id}`;
  useEffect(() => {
    // Seen at once, also by a screen reader; a stray Enter does not answer it.
    if (focus) heading.current?.focus();
  }, [focus]);
  return (
    <section className="approval" aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1}>
        {approval.kind === "tool" ? "The agent wants to run" : "The run wants to"}:{" "}
        <code>{approval.action}</code>
      </h2>
      {approval.reason && <p>Asked because {approval.reason}.</p>}
      {approval.detail && <pre>{approval.detail}</pre>}
      <div className="buttons">
        <button
          type="button"
          onClick={() => {
            answer(false);
          }}
        >
          Deny
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => {
            answer(true);
          }}
        >
          Allow
        </button>
      </div>
    </section>
  );
}

function Composer(props: {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  busy: boolean;
  send: (text: string) => Promise<void>;
  stop: () => void;
}) {
  const { inputRef, busy, send, stop } = props;
  const [text, setText] = useState("");
  const submit = () => {
    const message = text.trim();
    if (message === "" || busy) return;
    setText("");
    void send(message);
  };
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape" && busy) {
      e.preventDefault();
      stop();
    }
  };
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor="message" className="hidden">
        Message
      </label>
      <textarea
        id="message"
        ref={inputRef}
        autoFocus
        rows={3}
        value={text}
        placeholder="Message the agent (Enter sends, Shift+Enter is a new line)"
        onChange={(e) => {
          setText(e.target.value);
        }}
        onKeyDown={keys}
      />
      {busy ? (
        <button type="button" onClick={stop}>
          Stop
        </button>
      ) : (
        <button type="submit" className="primary" disabled={text.trim() === ""}>
          Send
        </button>
      )}
    </form>
  );
}
