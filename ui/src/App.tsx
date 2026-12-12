import { useCallback, useEffect, useReducer, useRef, useState, type KeyboardEvent } from "react";
import { ApiError, get, pairFromAddress, post } from "./api.js";
import { Memory } from "./Memory.js";
import { Providers } from "./Providers.js";
import { Runs } from "./Runs.js";
import { Icon, type IconName } from "./Icon.js";
import { Markdown } from "./markdown.js";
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
    <Shell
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

interface Conversation {
  readonly id: string;
  readonly title: string;
  readonly updated: string;
  readonly messages: number;
}

interface Changes {
  readonly files: readonly {
    readonly path: string;
    readonly added: number;
    readonly removed: number;
    readonly status: string;
  }[];
  readonly added: number;
  readonly removed: number;
}

const VIEW_ICONS: Record<Section, IconName> = {
  conversation: "chat",
  runs: "runs",
  providers: "providers",
  memory: "memory",
};

/** Items in a row that are tool calls fold into one line, as "Ran 3 actions". */
type Block =
  | { readonly kind: "item"; readonly item: Item }
  | { readonly kind: "tools"; readonly key: string; readonly items: readonly Item[] };

function blocks(items: readonly Item[]): Block[] {
  const out: Block[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (item.kind === "tool" && last?.kind === "tools") {
      out[out.length - 1] = { ...last, items: [...last.items, item] };
    } else if (item.kind === "tool") {
      out.push({ kind: "tools", key: item.key, items: [item] });
    } else {
      out.push({ kind: "item", item });
    }
  }
  return out;
}

function Shell(props: {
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
  const [sidebar, setSidebar] = useState(true);
  const [panel, setPanel] = useState(true);
  const composer = useRef<HTMLTextAreaElement>(null);

  const status = !connected
    ? "The connection to the agent was lost: reconnecting…"
    : view.approvals.length > 0
      ? "Waiting for your answer."
      : view.busy
        ? "The agent is answering…"
        : "";

  const title =
    section === "conversation"
      ? state.conversation.title ||
        // A new conversation is named by its first message, as the sidebar lists it.
        view.items.find((item) => item.kind === "user")?.text.split("\n")[0] ||
        "New conversation"
      : (SECTIONS.find(([id]) => id === section)?.[1] ?? "");

  return (
    <div
      className={`shell${sidebar ? "" : " no-sidebar"}${panel && section === "conversation" ? "" : " no-panel"}`}
    >
      {sidebar && (
        <Sidebar
          state={state}
          view={view}
          section={section}
          show={setSection}
          act={act}
          reload={reload}
          connected={connected}
          hide={() => {
            setSidebar(false);
          }}
        />
      )}
      <div className="main">
        <header className="top">
          {!sidebar && (
            <button
              type="button"
              className="icon-button"
              aria-label="Show the sidebar"
              onClick={() => {
                setSidebar(true);
              }}
            >
              <Icon name="sidebar" />
            </button>
          )}
          <h1 className="title">{title}</h1>
          {section === "conversation" && (
            <button
              type="button"
              className="icon-button"
              aria-label={panel ? "Hide the side panel" : "Show the side panel"}
              aria-pressed={panel}
              onClick={() => {
                setPanel(!panel);
              }}
            >
              <Icon name="panel" />
            </button>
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
              {blocks(view.items).map((block) =>
                block.kind === "item" ? (
                  <Message key={block.item.key} item={block.item} />
                ) : block.items.length === 1 && block.items[0] ? (
                  <Message key={block.key} item={block.items[0]} />
                ) : (
                  <ToolGroup key={block.key} items={block.items} />
                ),
              )}
              <End items={view.items} />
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
                void act(() =>
                  post(`/api/approvals/${encodeURIComponent(approval.id)}`, { allow }),
                );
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
              state={state}
              act={act}
              reload={reload}
              send={(text) => act(() => post("/api/chat", { text }))}
              stop={() => {
                void act(() => post("/api/chat/cancel"));
              }}
            />
          )}
        </footer>
      </div>
      {panel && section === "conversation" && (
        <SidePanel
          state={state}
          busy={view.busy}
          showMemory={() => {
            setSection("memory");
          }}
        />
      )}
    </div>
  );
}

/** Keeps the newest message in sight as the conversation grows. */
function End(props: { items: readonly Item[] }) {
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [props.items]);
  return <li ref={end} className="end" aria-hidden="true" />;
}

function Sidebar(props: {
  state: ServerState;
  view: View;
  section: Section;
  show: (section: Section) => void;
  act: (run: () => Promise<unknown>) => Promise<void>;
  reload: () => Promise<void>;
  connected: boolean;
  hide: () => void;
}) {
  const { state, view, section, show, act, reload, connected } = props;
  const [conversations, setConversations] = useState<readonly Conversation[]>([]);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(true);
  const current = state.conversation.id;

  useEffect(() => {
    void act(async () => {
      setConversations((await get<{ sessions: Conversation[] }>("/api/sessions")).sessions);
    });
    // Read again when a conversation starts, changes, or a turn ends.
  }, [act, current, view.busy]);

  const shown = conversations.filter(
    (c) => query.trim() === "" || c.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const go = (run: () => Promise<unknown>) => {
    void act(async () => {
      await run();
      await reload();
      show("conversation");
    });
  };

  return (
    <nav className="sidebar" aria-label="Sidebar">
      <div className="sidebar-top">
        <button
          type="button"
          className="icon-button"
          aria-label="Hide the sidebar"
          onClick={props.hide}
        >
          <Icon name="sidebar" />
        </button>
        <span className="brand">Grafeno Agent</span>
      </div>
      <ul className="side-actions">
        <li>
          <button
            type="button"
            className="side-item"
            disabled={view.busy}
            onClick={() => {
              go(() => post("/api/sessions/new"));
            }}
          >
            <Icon name="plus" /> New conversation
          </button>
        </li>
        <li>
          <button
            type="button"
            className="side-item"
            aria-expanded={searching}
            onClick={() => {
              setSearching(!searching);
              setQuery("");
            }}
          >
            <Icon name="search" /> Search
          </button>
        </li>
        {SECTIONS.filter(([id]) => id !== "conversation").map(([id, label]) => (
          <li key={id}>
            <button
              type="button"
              className="side-item"
              aria-current={section === id ? "page" : undefined}
              onClick={() => {
                show(id);
              }}
            >
              <Icon name={VIEW_ICONS[id]} /> {label}
              {id === "runs" && view.approvals.some((a) => a.kind === "run") ? " •" : ""}
            </button>
          </li>
        ))}
      </ul>
      {searching && (
        <div className="side-search">
          <label htmlFor="conversation-query" className="hidden">
            Search conversations
          </label>
          <input
            id="conversation-query"
            type="search"
            autoFocus
            placeholder="Search conversations"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
          />
        </div>
      )}
      <div className="side-group">
        <button
          type="button"
          className="group-title"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {state.project} <Icon name={open ? "down" : "chevron"} className="small" />
        </button>
        {open && (
          <ul className="conversations" aria-label={`Conversations in ${state.project}`}>
            {shown.length === 0 && (
              <li className="muted side-note">
                {query ? "Nothing matches." : "No conversations yet."}
              </li>
            )}
            {shown.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="side-item conversation-item"
                  aria-current={section === "conversation" && c.id === current ? "page" : undefined}
                  disabled={view.busy && c.id !== current}
                  title={c.title}
                  onClick={() => {
                    if (c.id === current) show("conversation");
                    else go(() => post(`/api/sessions/${encodeURIComponent(c.id)}/resume`));
                  }}
                >
                  {c.title || "New conversation"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="side-foot">
        <span className={`dot${connected ? " on" : ""}`} aria-hidden="true" />
        {connected ? "This computer" : "Reconnecting…"}
      </p>
    </nav>
  );
}

function SidePanel(props: { state: ServerState; busy: boolean; showMemory: () => void }) {
  const { state, busy, showMemory } = props;
  const [changes, setChanges] = useState<Changes | undefined>();
  const [session, setSession] = useState(state.session);

  useEffect(() => {
    // What the work changed, read again after each turn.
    if (busy) return;
    let gone = false;
    void get<Changes>("/api/changes").then(
      (read) => {
        if (!gone) setChanges(read);
      },
      () => undefined,
    );
    // The context a turn used shows once it ends.
    void get<ServerState>("/api/state").then(
      (read) => {
        if (!gone) setSession(read.session);
      },
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [busy, state.conversation.id]);

  const context = session?.context;
  const turns = session?.turns ?? 0;
  const percent =
    context?.window && context.window > 0
      ? Math.min(100, Math.round((context.used / context.window) * 100))
      : undefined;

  return (
    <aside className="side-panel" aria-label="Environment">
      <section aria-labelledby="env-heading">
        <h2 id="env-heading">Environment</h2>
        <ul className="env">
          <li>
            <Icon name="computer" /> This computer
          </li>
          <li title={state.path}>
            <Icon name="folder" /> {state.project}
            {state.path && <span className="muted"> · {state.path}</span>}
          </li>
          {state.branch && (
            <li>
              <Icon name="branch" /> {state.branch}
            </li>
          )}
          <li>
            <button type="button" className="side-item" onClick={showMemory}>
              <Icon name="memory" /> Memory
            </button>
          </li>
        </ul>
      </section>
      <section aria-labelledby="context-heading">
        <h2 id="context-heading" className="row">
          Context
          <span className="muted">{percent === undefined ? "" : `${String(percent)} %`}</span>
        </h2>
        {context ? (
          <>
            {percent !== undefined && (
              <meter
                className="context-meter"
                min={0}
                max={100}
                low={70}
                high={90}
                optimum={0}
                value={percent}
                aria-label="Context used"
              />
            )}
            <p className="muted">
              {compactNumber(context.used)}
              {context.window ? ` of ${compactNumber(context.window)}` : ""} tokens · {turns} turn
              {turns === 1 ? "" : "s"}
            </p>
          </>
        ) : (
          <p className="muted">
            {turns === 0
              ? "Nothing sent yet."
              : `${String(turns)} turn${turns === 1 ? "" : "s"} · the provider did not say how full the context is.`}
          </p>
        )}
      </section>
      <section aria-labelledby="changes-heading">
        <h2 id="changes-heading">Changes</h2>
        {changes === undefined ? (
          <p className="muted">Reading git…</p>
        ) : changes.files.length === 0 ? (
          <p className="muted">No changes in the project.</p>
        ) : (
          <details className="changes">
            <summary>
              <Icon name="changes" /> {changes.files.length} file
              {changes.files.length === 1 ? "" : "s"}{" "}
              <span className="added">+{changes.added}</span>{" "}
              <span className="removed">−{changes.removed}</span>
            </summary>
            <ul>
              {changes.files.map((f) => (
                <li key={f.path} title={f.path}>
                  <span className="file">{f.path}</span>{" "}
                  {f.status === "new" ? (
                    <span className="added">new</span>
                  ) : (
                    <>
                      <span className="added">+{f.added}</span>{" "}
                      <span className="removed">−{f.removed}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </aside>
  );
}

const compactNumber = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1000
      ? `${(n / 1000).toFixed(1)}k`
      : String(n);

function ToolGroup(props: { items: readonly Item[] }) {
  const { items } = props;
  const pending = items.some((i) => i.kind === "tool" && i.pending);
  const failed = items.filter((i) => i.kind === "tool" && i.failed).length;
  return (
    <li className="tool-group">
      <details open={pending}>
        <summary>
          {pending ? "Running" : "Ran"} {items.length} actions
          {failed > 0 ? ` (${String(failed)} failed)` : ""}{" "}
          <Icon name="chevron" className="small" />
        </summary>
        <ol>
          {items.map((item) => (
            <Message key={item.key} item={item} />
          ))}
        </ol>
      </details>
    </li>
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
          <div className="md">
            <Markdown text={item.text.trimStart()} />
          </div>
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
  state: ServerState;
  act: (run: () => Promise<unknown>) => Promise<void>;
  reload: () => Promise<void>;
  send: (text: string) => Promise<void>;
  stop: () => void;
}) {
  const { inputRef, busy, state, act, reload, send, stop } = props;
  const [text, setText] = useState("");
  const [models, setModels] = useState<readonly { id: string; name: string }[]>([]);
  const [mode, setMode] = useState(
    state.permissions.scope === "agent" ? "" : state.permissions.mode,
  );

  useEffect(() => {
    void get<{ models: { id: string; name: string }[] }>("/api/models").then(
      (read) => {
        setModels(read.models);
      },
      () => undefined,
    );
  }, [state.provider.id]);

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
  const choose = (body: Record<string, unknown>) => {
    void act(async () => {
      await post("/api/model", body);
      await reload();
    });
  };
  // The model in use is listed even when the provider's list does not name it.
  const options = models.some((m) => m.id === state.model)
    ? models
    : [{ id: state.model, name: state.model }, ...models];
  const efforts = state.efforts ?? [];

  return (
    <div className="composer-wrap">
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
          rows={2}
          value={text}
          placeholder={`Message the agent in ${state.project} (Enter sends, Shift+Enter is a new line)`}
          onChange={(e) => {
            setText(e.target.value);
          }}
          onKeyDown={keys}
        />
        {busy ? (
          <button type="button" className="round" aria-label="Stop" onClick={stop}>
            <Icon name="stop" />
          </button>
        ) : (
          <button
            type="submit"
            className="round primary"
            aria-label="Send"
            disabled={text.trim() === ""}
          >
            <Icon name="send" />
          </button>
        )}
      </form>
      <div className="composer-bar">
        <span className="muted provider-name">{state.provider.name}</span>
        <label className="pick" title={state.provider.name}>
          <span className="hidden">Model</span>
          <select
            value={state.model}
            disabled={busy}
            onChange={(e) => {
              choose({ model: e.target.value });
            }}
          >
            {options.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        {efforts.length > 0 && (
          <label className="pick">
            <span className="hidden">Effort</span>
            <select
              value={state.effort ?? ""}
              disabled={busy}
              onChange={(e) => {
                choose({ effort: e.target.value });
              }}
            >
              {state.effort === null && <option value="">Default effort</option>}
              {efforts.map((effort) => (
                <option key={effort} value={effort}>
                  {effort}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="pick">
          <span className="hidden">Permissions</span>
          <select
            value={mode}
            onChange={(e) => {
              const value = e.target.value;
              setMode(value);
              void act(() => post("/api/permissions", { mode: value === "" ? null : value }));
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
      </div>
    </div>
  );
}
