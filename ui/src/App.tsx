import {
  useCallback,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useRemembered } from "./remembered.js";
import { Extensions } from "./Extensions.js";
import { ApiError, get, pairFromAddress, post, upload } from "./api.js";
import { Memories } from "./Memories.js";
import { FolderPicker } from "./Folders.js";
import { Providers } from "./Providers.js";
import { Runs, type Orchestrate } from "./Runs.js";
import { Dashboard } from "./Dashboard.js";
import { Schedules } from "./Schedules.js";
import { PROBLEM_LABELS, useProviderChecks } from "./provider-checks.js";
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
  "tool_output",
  "tool_input",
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
  ["schedules", "Scheduled"],
  ["providers", "Providers"],
  ["extensions", "Extensions"],
  ["memory", "Memory"],
] as const;
/** A phone-sized window, where the sidebar is a drawer over the page. */
function narrowScreen(): boolean {
  return typeof matchMedia === "function" && matchMedia("(max-width: 44rem)").matches;
}

/** The views: the sidebar's, and the dashboard (the logo opens it). */
type Section = (typeof SECTIONS)[number][0] | "home";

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
  // A state read before events already shown is older than the view: it never takes it back.
  if (action.type === "reset") return action.view.lastEvent < view.lastEvent ? view : action.view;
  return apply(view, action.event);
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

interface Project {
  readonly name: string;
  readonly path: string;
  /** Other folders it works in. */
  readonly folders?: readonly string[];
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

const VIEW_ICONS: Record<(typeof SECTIONS)[number][0], IconName> = {
  conversation: "chat",
  runs: "runs",
  schedules: "clock",
  providers: "providers",
  extensions: "puzzle",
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
  const [orchestrate, setOrchestrate] = useState<Orchestrate | undefined>();
  // On a phone the sidebar is a drawer: closed at first, and closed again once something is chosen.
  const [sidebar, setSidebar] = useState(() => !narrowScreen());
  const [newChatAsked, setNewChatAsked] = useState(0);
  const [panel, setPanel] = useState(true);
  const composer = useRef<HTMLTextAreaElement>(null);

  const status = !connected
    ? "The connection to the agent was lost: reconnecting…"
    : view.approvals.length > 0
      ? "Waiting for your answer."
      : "";

  const title =
    section === "conversation"
      ? state.conversation.title ||
        // A new conversation is named by its first message, as the sidebar lists it.
        view.items.find((item) => item.kind === "user")?.text.split("\n")[0] ||
        "New conversation"
      : section === "home"
        ? "Home"
        : (SECTIONS.find(([id]) => id === section)?.[1] ?? "");

  return (
    <div
      className={`shell${sidebar ? "" : " no-sidebar"}${panel && section === "conversation" ? "" : " no-panel"}`}
    >
      {sidebar && narrowScreen() && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={() => {
            setSidebar(false);
          }}
        />
      )}
      {sidebar && (
        <Sidebar
          state={state}
          view={view}
          section={section}
          show={(next) => {
            setSection(next);
            if (narrowScreen()) setSidebar(false);
          }}
          act={act}
          reload={reload}
          connected={connected}
          newChatAsked={newChatAsked}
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
          <span className="mode-indicator">
            {section === "runs"
              ? "Orchestrator"
              : state.mode?.auto
                ? "Auto"
                : `Specific · ${state.provider.name}`}
          </span>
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
          <Page>
            <Runs tick={runTick} act={act} request={orchestrate} />
          </Page>
        )}
        {section === "schedules" && (
          <Page>
            <Schedules
              act={act}
              open={(project, conversation) => {
                void act(async () => {
                  await post("/api/projects/select", { path: project });
                  await post(`/api/sessions/${encodeURIComponent(conversation)}/resume`);
                  await reload();
                  setSection("conversation");
                });
              }}
            />
          </Page>
        )}
        {section === "extensions" && (
          <Page>
            <Extensions act={act} />
          </Page>
        )}
        {section === "providers" && (
          <Page>
            <Providers act={act} reload={reload} />
          </Page>
        )}
        {section === "home" && (
          <Page>
            <Dashboard
              state={state}
              newConversation={() => {
                setSidebar(true);
                setNewChatAsked((n) => n + 1);
              }}
              openConversations={() => {
                setSection("conversation");
              }}
              open={setSection}
            />
          </Page>
        )}
        {section === "memory" && (
          <Page>
            <Memories state={state} act={act} />
          </Page>
        )}
        {section === "conversation" && (
          <main className="conversation">
            <ol className="log" role="log" aria-label="Conversation" aria-live="polite">
              {view.items.length === 0 && (
                <li className="empty">
                  <img
                    className="empty-mark"
                    src="/grafeno-mark.svg"
                    width="220"
                    height="220"
                    alt=""
                  />
                  <span className="empty-name">G R A F E N O</span>
                  <span className="empty-agent">Agent</span>
                  <p>
                    {state.home && !state.inProject
                      ? "Write what you want done."
                      : `Write what you want done in ${state.project}.`}
                  </p>
                </li>
              )}
              {blocks(view.items).map((block) =>
                block.kind === "item" ? (
                  <Message
                    key={block.item.key}
                    item={block.item}
                    conversation={state.conversation.id}
                  />
                ) : block.items.length === 1 && block.items[0] ? (
                  <Message key={block.key} item={block.items[0]} />
                ) : (
                  <ToolGroup key={block.key} items={block.items} />
                ),
              )}
              <End key={state.conversation.id} items={view.items} />
              {view.busy && !writing(view.items) && view.approvals.length === 0 && (
                <li className="working" aria-label="The agent is working">
                  <span className="dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                </li>
              )}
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
              send={(text, files) =>
                act(() => post("/api/chat", files.length > 0 ? { text, files } : { text }))
              }
              orchestrate={(text) => {
                setOrchestrate({ text, at: Date.now() });
                setSection("runs");
              }}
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
          act={act}
          reload={reload}
          showMemory={() => {
            setSection("memory");
          }}
        />
      )}
    </div>
  );
}

/**
 * Keeps the newest message in sight as the conversation grows, while the
 * person is at its end: scrolling up to read stops it, and coming back to
 * the end (or sending a message) starts it again.
 */
/** A folder's path that breaks over lines after a separator, not inside a name. */
function folderLines(path: string): ReactNode[] {
  return path
    .split(/(?<=[\\/])/)
    .flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]));
}

/**
 * A page of the interface (Runs, Memory, Extensions…). When it opens, the
 * keyboard goes to it, so PageDown, End and the arrows scroll it, not the
 * sidebar whose button opened it; a field the page focuses itself keeps it.
 */
function Page(props: { children: ReactNode }) {
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    const page = main.current;
    if (page && !page.contains(document.activeElement)) page.focus({ preventScroll: true });
  }, []);
  return (
    <main ref={main} className="page" tabIndex={-1}>
      {props.children}
    </main>
  );
}

function End(props: { items: readonly Item[] }) {
  const end = useRef<HTMLLIElement>(null);
  const stuck = useRef(true);
  useEffect(() => {
    const box = end.current?.closest<HTMLElement>(".conversation");
    const log = end.current?.parentElement;
    if (!box || !log) return;
    const follow = () => {
      if (stuck.current) box.scrollTop = box.scrollHeight;
    };
    // Only the person leaves the end (a wheel, a key, a touch, the scroll bar):
    // the page's own scrolling as the reply grows never does. Back at the end, it follows again.
    const scrolled = () => {
      if (box.scrollHeight - box.scrollTop - box.clientHeight < 16) stuck.current = true;
    };
    const away = () => {
      stuck.current = false;
    };
    const wheel = (event: WheelEvent) => {
      if (event.deltaY < 0) away();
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (["ArrowUp", "PageUp", "Home"].includes(event.key)) away();
    };
    const grab = (event: PointerEvent) => {
      // The scroll bar is the box itself, not a message in it.
      if (event.target === box) away();
    };
    // The reply grows frame by frame without a new item: follow its size, not the items.
    const watch = new ResizeObserver(follow);
    watch.observe(log);
    box.addEventListener("scroll", scrolled, { passive: true });
    box.addEventListener("wheel", wheel, { passive: true });
    box.addEventListener("touchmove", away, { passive: true });
    box.addEventListener("keydown", key);
    box.addEventListener("pointerdown", grab);
    follow();
    return () => {
      watch.disconnect();
      box.removeEventListener("scroll", scrolled);
      box.removeEventListener("wheel", wheel);
      box.removeEventListener("touchmove", away);
      box.removeEventListener("keydown", key);
      box.removeEventListener("pointerdown", grab);
    };
  }, []);
  const last = props.items.at(-1);
  useEffect(() => {
    // The person's own message brings the end back into sight.
    if (last?.kind === "user") {
      stuck.current = true;
      const box = end.current?.closest<HTMLElement>(".conversation");
      if (box) box.scrollTop = box.scrollHeight;
    }
  }, [last?.key, last?.kind]);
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
  /** Changes when another view asks for a new conversation (the dashboard's button). */
  newChatAsked: number;
  hide: () => void;
}) {
  const { state, view, section, show, act, reload, connected, newChatAsked } = props;
  const [conversations, setConversations] = useState<readonly Conversation[]>([]);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [projects, setProjects] = useState<readonly Project[]>([]);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [projectForm, setProjectForm] = useState(false);
  const [newChatTarget, setNewChatTarget] = useState<string | null | undefined>();
  const [deleteTarget, setDeleteTarget] = useState<
    (Conversation & { where: string | null }) | undefined
  >();
  const [removeTarget, setRemoveTarget] = useState<Project | undefined>();
  const [removeChats, setRemoveChats] = useState(false);
  const [foldersTarget, setFoldersTarget] = useState<Project | undefined>();
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    items: readonly { label: string; run: () => void }[];
  }>();
  const menuRef = useRef<HTMLDivElement>(null);
  /** What had the focus when the menu opened: it gets it back when the menu closes. */
  const opener = useRef<HTMLElement | null>(null);
  const nativePopover =
    typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;
  const current = state.conversation.id;

  useEffect(() => {
    void act(async () => {
      setConversations((await get<{ sessions: Conversation[] }>("/api/sessions")).sessions);
    });
    // Read again when a conversation starts, changes, or a turn ends.
  }, [act, current, view.busy]);
  useEffect(() => {
    void get<{ projects: Project[] }>("/api/projects").then(
      (read) => {
        setProjects(read.projects);
      },
      () => undefined,
    );
  }, [state.path]);
  useEffect(() => {
    if (!menu) return;
    // The keyboard goes into the menu, on its first item.
    queueMicrotask(() => {
      menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    });
    if (nativePopover) menuRef.current?.showPopover();
    else {
      const dismiss = (event: PointerEvent) => {
        if (!menuRef.current?.contains(event.target as Node)) setMenu(undefined);
      };
      const escape = (event: globalThis.KeyboardEvent) => {
        if (event.key === "Escape") setMenu(undefined);
      };
      document.addEventListener("pointerdown", dismiss);
      document.addEventListener("keydown", escape);
      return () => {
        document.removeEventListener("pointerdown", dismiss);
        document.removeEventListener("keydown", escape);
      };
    }
  }, [menu, nativePopover]);

  const matching = (list: readonly Conversation[]) =>
    list.filter(
      (c) => query.trim() === "" || c.title.toLowerCase().includes(query.trim().toLowerCase()),
    );
  // Where the open conversation is: a project's folder, or null outside any project.
  const here: string | null = state.home && !state.inProject ? null : (state.path ?? null);
  const [openProjects, setOpenProjects] = useState<ReadonlySet<string>>(new Set());
  const [others, setOthers] = useState<Readonly<Record<string, readonly Conversation[]>>>({});
  const [loose, setLoose] = useState<readonly Conversation[]>([]);
  const readOthers = useCallback((path: string) => {
    void get<{ sessions: Conversation[] }>(
      `/api/sessions?project=${encodeURIComponent(path)}`,
    ).then(
      (read) => {
        if (path === "") setLoose(read.sessions);
        else setOthers((known) => ({ ...known, [path]: read.sessions }));
      },
      () => undefined,
    );
  }, []);
  useEffect(() => {
    // Outside the open project: the conversations outside any project, and the projects open in the list.
    if (state.home && state.inProject) readOthers("");
    for (const path of openProjects) if (path !== here) readOthers(path);
  }, [state.home, state.inProject, openProjects, here, readOthers, current, view.busy]);
  const toggleProject = (path: string) => {
    setOpenProjects((known) => {
      const next = new Set(known);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };
  /** Opens a conversation, first opening where it is (a project, or outside any). */
  const openConversation = (c: Conversation, where: string | null) => {
    if (c.id === current && where === here) {
      show("conversation");
      return;
    }
    go(async () => {
      if (where !== here) await post("/api/projects/select", { path: where });
      return post(`/api/sessions/${encodeURIComponent(c.id)}/resume`);
    });
  };
  const conversationItems = (list: readonly Conversation[], where: string | null) => {
    const items = matching(list);
    if (items.length === 0)
      return (
        <li className="muted side-note">{query ? "Nothing matches." : "No conversations yet."}</li>
      );
    return items.map((c) => {
      const open = c.id === current && where === here;
      return (
        <li key={c.id}>
          <button
            type="button"
            className="side-item conversation-item"
            aria-current={section === "conversation" && open ? "page" : undefined}
            disabled={view.busy && !open}
            title={c.title}
            onClick={() => {
              openConversation(c, where);
            }}
            onContextMenu={(event) => {
              openMenu(event, [
                {
                  label: "Open conversation",
                  run: () => {
                    openConversation(c, where);
                  },
                },
                {
                  label: "New conversation",
                  run: () => {
                    newChat(where);
                  },
                },
                {
                  label: "Delete conversation",
                  run: () => {
                    setDeleteTarget({ ...c, where });
                  },
                },
              ]);
            }}
          >
            {c.title || "Untitled conversation"}
          </button>
        </li>
      );
    });
  };
  const [notice, setNotice] = useState("");
  const go = (run: () => Promise<unknown>) => {
    setNotice("");
    void act(async () => {
      const answer = await run();
      await reload();
      show("conversation");
      // Said by the server when it could not do quite what was asked (a provider switched off).
      const said = (answer as { notice?: unknown } | undefined)?.notice;
      if (typeof said === "string") setNotice(said);
    });
  };
  const selectProject = (path: string) => {
    go(() => post("/api/projects/select", { path }));
  };
  const newChat = (path: string | null = null) => {
    setNewChatTarget(path);
  };
  useEffect(() => {
    if (newChatAsked > 0) setNewChatTarget(null);
  }, [newChatAsked]);
  const openMenu = (
    event: MouseEvent<HTMLElement>,
    items: readonly { label: string; run: () => void }[],
  ) => {
    event.preventDefault();
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMenu({
      x: Math.min(event.clientX, window.innerWidth - 220),
      y: Math.min(event.clientY, window.innerHeight - items.length * 42 - 12),
      items,
    });
  };
  const projectActions = [
    {
      label: "New conversation",
      run: () => {
        newChat();
      },
    },
    {
      label: "New project",
      run: () => {
        setProjectForm(true);
      },
    },
    {
      label: "Show projects",
      run: () => {
        setProjectsOpen(true);
      },
    },
    ...(state.path && !(state.home && !state.inProject)
      ? [
          {
            label: "Add this folder to projects",
            run: () => {
              void act(async () => {
                await post("/api/projects/new", { name: state.project, path: state.path });
                setProjects((await get<{ projects: Project[] }>("/api/projects")).projects);
                setProjectsOpen(true);
              });
            },
          },
        ]
      : []),
  ];

  return (
    <nav
      className="sidebar"
      aria-label="Sidebar"
      onContextMenu={(event) => {
        if (event.target === event.currentTarget) openMenu(event, projectActions);
      }}
    >
      <div className="sidebar-top">
        <button
          type="button"
          className="icon-button"
          aria-label="Hide the sidebar"
          onClick={props.hide}
        >
          <Icon name="sidebar" />
        </button>
        <button
          type="button"
          className="brand"
          aria-label="Grafeno Agent: home"
          aria-current={section === "home" ? "page" : undefined}
          onClick={() => {
            show("home");
          }}
        >
          <img src="/grafeno-mark.svg" width="28" height="28" alt="" /> GRAFENO <span>Agent</span>
        </button>
      </div>
      <ul className="side-actions">
        <li>
          <button
            type="button"
            className="side-item"
            disabled={view.busy}
            onClick={() => {
              newChat();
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
        <div className="project-header">
          <button
            type="button"
            className="group-title"
            aria-expanded={projectsOpen}
            onClick={() => {
              setProjectsOpen(!projectsOpen);
            }}
            onContextMenu={(event) => {
              openMenu(event, projectActions);
            }}
          >
            PROJECTS <Icon name={projectsOpen ? "down" : "chevron"} className="small" />
          </button>
          <button
            type="button"
            className="menu-trigger"
            aria-label="Project actions"
            aria-haspopup="menu"
            onClick={(event) => {
              openMenu(event, projectActions);
            }}
          >
            ···
          </button>
        </div>
        {projectsOpen && (
          <ul className="project-list" aria-label="Projects">
            {projects.map((project) => {
              const here = state.inProject !== false && project.path === state.path;
              const expanded = openProjects.has(project.path);
              const list = here ? conversations : (others[project.path] ?? []);
              return (
                <li key={project.path}>
                  <button
                    type="button"
                    className="side-item project-item"
                    aria-expanded={expanded}
                    aria-current={here ? "page" : undefined}
                    onClick={() => {
                      toggleProject(project.path);
                    }}
                    onContextMenu={(event) => {
                      openMenu(event, [
                        {
                          label: `Open ${project.name}`,
                          run: () => {
                            selectProject(project.path);
                          },
                        },
                        {
                          label: "New conversation here",
                          run: () => {
                            newChat(project.path);
                          },
                        },
                        {
                          label: "New project",
                          run: () => {
                            setProjectForm(true);
                          },
                        },
                        {
                          label: "Folders…",
                          run: () => {
                            setFoldersTarget(project);
                          },
                        },
                        {
                          label: "Copy folder path",
                          run: () => {
                            void navigator.clipboard.writeText(project.path);
                          },
                        },
                        // The open one too, where there is a place outside projects to go on in.
                        ...(here && !state.home
                          ? []
                          : [
                              {
                                label: "Remove from project list",
                                run: () => {
                                  setRemoveTarget(project);
                                },
                              },
                            ]),
                      ]);
                    }}
                  >
                    <Icon name={expanded ? "down" : "chevron"} className="small" /> {project.name}
                  </button>
                  {expanded && (
                    <ul
                      className="conversations nested"
                      aria-label={`Conversations in ${project.name}`}
                    >
                      {conversationItems(list, project.path)}
                      <li>
                        <button
                          type="button"
                          className="side-item muted"
                          onClick={() => {
                            newChat(project.path);
                          }}
                        >
                          <Icon name="plus" /> New conversation here
                        </button>
                      </li>
                    </ul>
                  )}
                </li>
              );
            })}
            <li>
              <button
                type="button"
                className="side-item"
                onClick={() => {
                  setProjectForm(true);
                }}
              >
                <Icon name="plus" /> New project
              </button>
            </li>
          </ul>
        )}
        {/* The conversations outside any project, one after another (no heading). */}
        <ul className="conversations" aria-label="Conversations">
          {/* Without a place apart, these are the open project's own. */}
          {conversationItems(
            state.home && state.inProject ? loose : conversations,
            state.home ? null : here,
          )}
        </ul>
      </div>
      <p className="side-notice" role="status">
        {notice}
      </p>
      <p className="side-foot">
        <span className={`dot${connected ? " on" : ""}`} aria-hidden="true" />
        {connected ? "This computer" : "Reconnecting…"}
      </p>
      {newChatTarget !== undefined && (
        <NewConversationDialog
          currentProvider={state.provider.id}
          project={
            newChatTarget === null
              ? state.home
                ? "no project"
                : state.project
              : (projects.find((project) => project.path === newChatTarget)?.name ?? state.project)
          }
          onClose={() => {
            setNewChatTarget(undefined);
          }}
          onCreate={(provider) => {
            const target = newChatTarget;
            go(async () => {
              // null: a conversation outside any project (when the server keeps them apart).
              if (target !== here && (target !== null || state.home))
                await post("/api/projects/select", { path: target });
              await post("/api/sessions/new", provider ? { provider } : {});
            });
            setNewChatTarget(undefined);
          }}
        />
      )}
      <div
        ref={menuRef}
        popover={nativePopover ? "auto" : undefined}
        data-fallback-open={!nativePopover && menu ? "true" : undefined}
        className="context-menu"
        role="menu"
        aria-label="Actions"
        style={menu ? { left: Math.max(8, menu.x), top: Math.max(8, menu.y) } : undefined}
        onToggle={(event) => {
          if (event.newState === "closed") {
            setMenu(undefined);
            opener.current?.focus();
          }
        }}
        onKeyDown={(event) => {
          const items = [
            ...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? []),
          ];
          const at = items.indexOf(document.activeElement as HTMLButtonElement);
          const to =
            event.key === "ArrowDown"
              ? (at + 1) % items.length
              : event.key === "ArrowUp"
                ? (at - 1 + items.length) % items.length
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? items.length - 1
                    : undefined;
          if (to !== undefined) {
            event.preventDefault();
            items[to]?.focus();
          } else if (event.key === "Escape" && !nativePopover) {
            setMenu(undefined);
            opener.current?.focus();
          }
        }}
      >
        {menu?.items.map((item) => (
          <button
            type="button"
            role="menuitem"
            key={item.label}
            onClick={() => {
              if (nativePopover) menuRef.current?.hidePopover();
              else setMenu(undefined);
              item.run();
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      {projectForm && (
        <ProjectDialog
          onClose={() => {
            setProjectForm(false);
          }}
          onCreate={async (name, folders, leftovers) => {
            // The first folder is the project's own; none: it gets one of its own.
            const created = await post<{ project: Project | null; leftovers?: Leftovers }>(
              "/api/projects/new",
              {
                name,
                ...(folders[0] ? { path: folders[0] } : {}),
                folders: folders.slice(1),
                ...(leftovers ? { leftovers } : {}),
              },
            );
            // An earlier project left things: the dialog asks what to do with them.
            if (!created.project) return created.leftovers;
            await post("/api/projects/select", { path: created.project.path });
            setProjectForm(false);
            await reload();
            show("conversation");
            return undefined;
          }}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          title="Delete conversation?"
          detail={`${deleteTarget.title || "This conversation"} is deleted for good, with what it said${
            deleteTarget.id === current && deleteTarget.where === here
              ? "; a new conversation opens in its place"
              : ""
          }. What the agent learned in its memory stays.`}
          onClose={() => {
            setDeleteTarget(undefined);
          }}
          onConfirm={() => {
            void act(async () => {
              const where = deleteTarget.where;
              await post(
                `/api/sessions/${encodeURIComponent(deleteTarget.id)}/delete`,
                where === here ? {} : { project: where ?? "" },
              );
              setConversations((list) => list.filter((item) => item.id !== deleteTarget.id));
              setDeleteTarget(undefined);
              if (where !== here) readOthers(where ?? "");
              // The open one gone: the page shows the new, empty one.
              await reload();
            });
          }}
        />
      )}
      {removeTarget && (
        <ConfirmDialog
          title="Remove project from list?"
          detail={
            removeChats
              ? `${removeTarget.name} is deleted for good: its conversations, its runs and its memory in Grafeno. Its folder stays on this computer.`
              : `${removeTarget.name} will disappear from this list. Its folder, conversations, runs and Grafeno memory stay on this computer: a project made again with its name or folder can take them up.`
          }
          confirmLabel="Remove"
          onClose={() => {
            setRemoveTarget(undefined);
            setRemoveChats(false);
          }}
          onConfirm={() => {
            void act(async () => {
              await post("/api/projects/remove", {
                path: removeTarget.path,
                conversations: removeChats,
              });
              setProjects((list) => list.filter((project) => project.path !== removeTarget.path));
              setRemoveTarget(undefined);
              setRemoveChats(false);
              // Every view showing it leaves it: the conversation, its memory.
              window.dispatchEvent(new CustomEvent("projects-changed"));
              await reload();
            });
          }}
        >
          <label className="check">
            <input
              type="checkbox"
              checked={removeChats}
              onChange={(e) => {
                setRemoveChats(e.target.checked);
              }}
            />{" "}
            Delete it for good: its conversations, runs and memory too
          </label>
        </ConfirmDialog>
      )}
      {foldersTarget && (
        <ProjectFoldersDialog
          project={foldersTarget}
          onClose={() => {
            setFoldersTarget(undefined);
          }}
          onSave={async (folders) => {
            await post("/api/projects/folders", { path: foldersTarget.path, folders });
            setFoldersTarget(undefined);
            window.dispatchEvent(new CustomEvent("projects-changed"));
            await reload();
          }}
        />
      )}
    </nav>
  );
}

function NewConversationDialog(props: {
  currentProvider: string;
  project: string;
  onClose: () => void;
  onCreate: (provider: string | undefined) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { providers: listed } = useProviderChecks();
  const providers = (listed ?? []).filter((p) => p.enabled);
  const [chosen, setChosen] = useState<string | undefined>();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const ready = providers.filter((p) => p.ready === true && p.problem !== "quota");
  // The current agent when it is ready, else the first ready one; the person's choice wins.
  const selected =
    chosen ??
    (ready.some((p) => p.id === props.currentProvider)
      ? props.currentProvider
      : (ready[0]?.id ?? ""));
  const loading = listed === undefined;
  return (
    <dialog
      ref={dialog}
      className="project-dialog new-conversation-dialog"
      aria-labelledby={titleId}
      onClose={props.onClose}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (!loading) props.onCreate(selected || undefined);
        }}
      >
        <div>
          <h2 id={titleId}>New conversation</h2>
          <p className="muted">Choose the agent for {props.project}.</p>
        </div>
        {loading ? (
          <p className="muted" role="status">
            Listing the agents…
          </p>
        ) : providers.length === 0 ? (
          <p className="muted">
            No agent is switched on: Providers turns one on. This chat will start without a model.
          </p>
        ) : (
          <fieldset className="agent-choices">
            <legend>Agent</legend>
            {providers.map((provider) => {
              const usable = provider.ready === true && provider.problem !== "quota";
              return (
                <label key={provider.id} className="agent-choice">
                  <input
                    type="radio"
                    name="provider"
                    value={provider.id}
                    disabled={!usable}
                    checked={selected === provider.id}
                    onChange={() => {
                      setChosen(provider.id);
                    }}
                  />
                  <span>{provider.name}</span>
                  {provider.ready === undefined ? (
                    <small aria-live="polite">checking…</small>
                  ) : provider.problem ? (
                    <small className="agent-problem" title={provider.detail}>
                      {PROBLEM_LABELS[provider.problem]}
                    </small>
                  ) : provider.id === props.currentProvider ? (
                    <small>Current</small>
                  ) : null}
                </label>
              );
            })}
          </fieldset>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={loading}>
            Create conversation
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A project's folders being chosen: the list, a typed path, and the folder picker. */
function FolderChooser(props: {
  folders: readonly string[];
  onChange: (folders: readonly string[]) => void;
  /** What the first is called ("Main" for a new project). */
  first: string;
  typed: string;
  onTyped: (typed: string) => void;
}) {
  const { folders, onChange, typed, onTyped } = props;
  const [picking, setPicking] = useState(false);
  const add = (more: readonly string[]) => {
    onChange([...folders, ...more.filter((f) => f !== "" && !folders.includes(f))]);
  };
  return (
    <>
      {folders.length > 0 && (
        <ul className="chosen-folders" aria-label="The project's folders">
          {folders.map((f, i) => (
            <li key={f}>
              <span className="muted">{i === 0 ? props.first : "Also"}</span>
              <code>{f}</code>
              <button
                type="button"
                className="icon-button"
                aria-label={`Take off ${f}`}
                onClick={() => {
                  onChange(folders.filter((x) => x !== f));
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="folder-add">
        <label>
          <span className="hidden">Folder path</span>
          <input
            value={typed}
            onChange={(event) => {
              onTyped(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && typed.trim() !== "") {
                event.preventDefault();
                add([typed.trim()]);
                onTyped("");
              }
            }}
            placeholder="Type a folder path"
          />
        </label>
        <button
          type="button"
          disabled={typed.trim() === ""}
          onClick={() => {
            add([typed.trim()]);
            onTyped("");
          }}
        >
          Add
        </button>
        <button
          type="button"
          onClick={() => {
            setPicking(true);
          }}
        >
          Browse…
        </button>
      </div>
      {/* Outside the dialog's form: the picker has a form of its own. */}
      {picking &&
        createPortal(
          <FolderPicker
            onClose={() => {
              setPicking(false);
            }}
            onChoose={add}
          />,
          document.body,
        )}
    </>
  );
}

/** What an earlier project of the same name or folder left, as the server says it. */
interface Leftovers {
  readonly name: string;
  readonly sessions: number;
  readonly runs: boolean;
}

function ProjectDialog(props: {
  onClose: () => void;
  /** Resolves to what an earlier project left, when the person must say what to do with it. */
  onCreate: (
    name: string,
    folders: readonly string[],
    leftovers?: "keep" | "clear",
  ) => Promise<Leftovers | undefined>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [folders, setFolders] = useState<readonly string[]>([]);
  const [typed, setTyped] = useState("");
  const [left, setLeft] = useState<Leftovers | undefined>();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const all = [...folders, ...(typed.trim() ? [typed.trim()] : [])];
  const create = async (leftovers?: "keep" | "clear") => {
    setBusy(true);
    setProblem(null);
    try {
      const asked = await props.onCreate(name.trim(), all, leftovers);
      if (asked) setLeft(asked);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="project-dialog"
      aria-label="New project"
      onClose={(event) => {
        // The folder picker's own closing reaches here too: only this dialog's ends it.
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          // Its own submit only, not the folder picker's.
          if (event.target === event.currentTarget) void create();
        }}
      >
        <h2>New project</h2>
        <p>
          Its folders are optional: with none, it gets a folder of its own. The first is its main
          one, created with Git if needed. Folders can be added later too.
        </p>
        <label>
          Name
          <input
            required={all.length === 0}
            maxLength={64}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setLeft(undefined);
            }}
            placeholder="Project name"
          />
        </label>
        <FolderChooser
          folders={folders}
          onChange={(next) => {
            setFolders(next);
            setLeft(undefined);
          }}
          first="Main"
          typed={typed}
          onTyped={setTyped}
        />
        {left ? (
          <div className="leftovers" role="alert">
            <p>
              A project named <strong>{left.name}</strong> was here before and left {left.sessions}{" "}
              conversation{left.sessions === 1 ? "" : "s"}
              {left.runs ? ", runs" : ""} and its memory. The new project can go on with them or
              start from nothing.
            </p>
            <div className="buttons">
              <button type="button" disabled={busy} onClick={() => void create("keep")}>
                Go on with them
              </button>
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => void create("clear")}
              >
                Start afresh (delete them)
              </button>
            </div>
          </div>
        ) : null}
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <div className="buttons">
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          {!left && (
            <button type="submit" className="primary" disabled={busy}>
              Create project
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

/** The folders of a project already made: others added or taken off (its main one stays). */
function ProjectFoldersDialog(props: {
  project: Project;
  onClose: () => void;
  onSave: (folders: readonly string[]) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [folders, setFolders] = useState<readonly string[]>(props.project.folders ?? []);
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="project-dialog"
      aria-label={`Folders of ${props.project.name}`}
      onClose={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (event.target !== event.currentTarget) return;
          setBusy(true);
          setProblem(null);
          const all = [...folders, ...(typed.trim() ? [typed.trim()] : [])];
          props.onSave(all).catch((error: unknown) => {
            setProblem(error instanceof Error ? error.message : String(error));
            setBusy(false);
          });
        }}
      >
        <h2>Folders of {props.project.name}</h2>
        <p>
          Main folder: <code>{props.project.path}</code>
        </p>
        <p className="muted">
          The agent also works in these, named by their whole path, with the same rules.
        </p>
        <FolderChooser
          folders={folders}
          onChange={setFolders}
          first="Also"
          typed={typed}
          onTyped={setTyped}
        />
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <div className="buttons">
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Save folders
          </button>
        </div>
      </form>
    </dialog>
  );
}

function ConfirmDialog(props: {
  title: string;
  detail: string;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="project-dialog"
      aria-labelledby={heading}
      onClose={props.onClose}
    >
      <h2 id={heading}>{props.title}</h2>
      <p>{props.detail}</p>
      {props.children}
      <div className="buttons">
        <button type="button" onClick={() => dialog.current?.close()}>
          Keep
        </button>
        <button type="button" className="danger" onClick={props.onConfirm}>
          {props.confirmLabel ?? "Delete"}
        </button>
      </div>
    </dialog>
  );
}

function SidePanel(props: {
  state: ServerState;
  busy: boolean;
  showMemory: () => void;
  act: (run: () => Promise<unknown>) => Promise<void>;
  reload: () => Promise<void>;
}) {
  const { state, busy, showMemory, act, reload } = props;
  const [said, setSaid] = useState("");
  const [changes, setChanges] = useState<Changes | undefined>();
  const [session, setSession] = useState(state.session);
  const [repo, setRepo] = useState({ root: state.gitRoot, branch: state.branch });

  // Only the latest reading is shown: an earlier one that answers late is dropped.
  const reading = useRef(0);
  const refreshGit = useCallback(() => {
    const mine = ++reading.current;
    void get<Changes>("/api/changes").then(
      (read) => {
        if (mine === reading.current) setChanges(read);
      },
      () => undefined,
    );
    void get<ServerState>("/api/state").then(
      (read) => {
        if (mine !== reading.current) return;
        setSession(read.session);
        setRepo({ root: read.gitRoot, branch: read.branch });
      },
      () => undefined,
    );
  }, []);

  useEffect(() => {
    // What the work changed, read again after each turn.
    if (busy) return;
    refreshGit();
  }, [busy, state.conversation.id, refreshGit]);

  const context = session?.context;
  const turns = session?.conversationTurns ?? session?.turns ?? 0;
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
          <li className="env-project">
            <span className="env-name">
              <Icon name="folder" /> {state.home && !state.inProject ? "No project" : state.project}
            </span>
            {state.path && <span className="muted env-path">{folderLines(state.path)}</span>}
          </li>
          <li>
            <button type="button" className="side-item" onClick={showMemory}>
              <Icon name="memory" /> Memory
            </button>
          </li>
        </ul>
      </section>
      <section aria-labelledby="git-heading" className="git-section">
        <h2 id="git-heading" className="row">
          Git{" "}
          <button type="button" className="mini-button" onClick={refreshGit}>
            Refresh
          </button>
        </h2>
        {repo.root ? (
          <>
            <p title={repo.root}>
              <Icon name="folder" /> {repo.root}
            </p>
            <p>
              <Icon name="branch" /> {repo.branch || "No branch yet"}
            </p>
          </>
        ) : (
          <p className="muted">This project is not a Git repository.</p>
        )}
      </section>
      <StoragePlaces conversation={state.conversation.id} act={act} />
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
        <div className="buttons">
          <button
            type="button"
            disabled={busy}
            title="The model saves where the work stands in memory (/checkpoint)"
            onClick={() => {
              setSaid("");
              void act(() => post("/api/chat/checkpoint"));
            }}
          >
            Checkpoint
          </button>
          <button
            type="button"
            disabled={busy}
            title="Saves a checkpoint, and the model goes on with a fresh context; the conversation is kept (/fresh)"
            onClick={() => {
              void act(async () => {
                const answer = await post<{ notice: string }>("/api/chat/fresh");
                setSaid(answer.notice);
                await reload();
              });
            }}
          >
            Fresh
          </button>
        </div>
        {said && (
          <p className="muted" role="status">
            {said}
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

/**
 * A reply as it is written. Text that comes in whole blocks (some agents
 * send a message at once) is shown a little at a time, faster the more is
 * waiting, so it reads as it comes; a reply read from the record is whole.
 */
const sizeOf = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;

interface Pending {
  readonly key: string;
  /** The conversation the server kept it for (known once it is sent). */
  readonly conversation?: string;
  readonly name: string;
  readonly size: number;
  readonly state: "sending" | "ready" | "failed";
  readonly preview?: string;
  readonly problem?: string;
}

/**
 * Files for the next message: each is sent to the server as soon as it is
 * chosen (dropped, pasted or picked), so the message goes at once.
 */
function useAttachments(conversation: string) {
  const [files, setFiles] = useState<readonly Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const clear = useCallback(() => {
    setFiles((list) => {
      for (const f of list) if (f.preview) URL.revokeObjectURL(f.preview);
      return [];
    });
  }, []);
  // Another conversation: what was kept for the one before is not sent with this one.
  // (The page may learn the open conversation's id after a file was sent for it.)
  useEffect(() => {
    setFiles((list) =>
      list.filter((f) => f.conversation === undefined || f.conversation === conversation),
    );
  }, [conversation]);
  const add = (chosen: FileList | readonly File[]) => {
    for (const file of [...chosen].slice(0, 10)) {
      const key = `${file.name}:${String(file.size)}:${String(Math.random())}`;
      const preview = /^image\//.test(file.type) ? URL.createObjectURL(file) : undefined;
      setFiles((list) => [
        ...list,
        {
          key,
          name: file.name || "pasted.png",
          size: file.size,
          state: "sending",
          ...(preview ? { preview } : {}),
        },
      ]);
      void upload<{ file: { name: string }; conversation: string }>(
        "/api/attachments",
        file,
        file.name || `pasted-${String(Date.now())}.png`,
      ).then(
        (sent) => {
          setFiles((list) =>
            list.map((f) =>
              f.key === key
                ? { ...f, name: sent.file.name, conversation: sent.conversation, state: "ready" }
                : f,
            ),
          );
        },
        (error: unknown) => {
          setFiles((list) =>
            list.map((f) =>
              f.key === key
                ? {
                    ...f,
                    state: "failed",
                    problem: error instanceof Error ? error.message : String(error),
                  }
                : f,
            ),
          );
        },
      );
    }
  };
  const remove = (key: string) => {
    setFiles((list) => {
      const gone = list.find((f) => f.key === key);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return list.filter((f) => f.key !== key);
    });
  };
  return { files, add, remove, clear, dragging, setDragging, picker };
}

interface Place {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly note: string;
  readonly exists: boolean;
}

/** Where the agent keeps what it makes: its folders, each opened in the file manager. */
function StoragePlaces(props: {
  conversation: string;
  act: (run: () => Promise<unknown>) => Promise<void>;
}) {
  const [places, setPlaces] = useRemembered<readonly Place[]>("storage.places");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    void get<{ places: Place[] }>("/api/storage").then(
      (read) => {
        setPlaces(read.places);
      },
      () => undefined,
    );
  }, [open, props.conversation, setPlaces]);
  return (
    <section aria-labelledby="storage-heading">
      <details
        className="storage"
        onToggle={(e) => {
          setOpen(e.currentTarget.open);
        }}
      >
        <summary>
          <h2 id="storage-heading">Files</h2>
        </summary>
        <ul className="places">
          {(places ?? []).map((p) => (
            <li key={p.id} title={p.path}>
              <button
                type="button"
                className="side-item"
                disabled={!p.exists}
                onClick={() => {
                  void props.act(() => post("/api/storage/open", { id: p.id }));
                }}
              >
                <Icon name="folder" /> {p.label}
              </button>
              <span className="muted path">{p.exists ? p.path : "Nothing kept yet"}</span>
              <span className="muted note">{p.note}</span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/** Whether the agent's reply is being written now (its caret shows it is working). */
function writing(items: readonly Item[]): boolean {
  const last = items.at(-1);
  return last?.kind === "assistant" && last.streaming;
}

function Reply(props: { text: string; streaming: boolean }) {
  const full = props.text.trimStart(); // A reply after a tool call often starts with blank lines.
  const [shown, setShown] = useState(props.streaming ? 0 : full.length);
  const reduced =
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  useEffect(() => {
    if (reduced || shown >= full.length) return;
    const frame = requestAnimationFrame(() => {
      // Close behind the model: what is waiting shows in about eight frames
      // (~130 ms), never slower than a fast typist; a chunk that came whole
      // (some agents send a message at once) still reads as it is written.
      setShown((at) => Math.min(full.length, at + Math.max(12, Math.ceil((full.length - at) / 8))));
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [shown, full.length, reduced]);
  const text = reduced ? full : full.slice(0, shown);
  return (
    <div className="md">
      <Markdown text={text} />
      {text.length < full.length || props.streaming ? (
        <span className="caret" aria-hidden="true" />
      ) : null}
    </div>
  );
}

function Message({ item, conversation }: { item: Item; conversation?: string }) {
  switch (item.kind) {
    case "user":
      return (
        <li className="message user">
          <span className="who">You</span>
          {item.files && item.files.length > 0 && (
            <ul className="message-files" aria-label="Attached files">
              {item.files.map((f) => {
                const url = conversation
                  ? `/api/attachments/${encodeURIComponent(conversation)}/${encodeURIComponent(f.name)}`
                  : undefined;
                return (
                  <li key={f.name}>
                    {url && /^image\/(png|jpeg|gif|webp)$/.test(f.type) ? (
                      <a href={url} target="_blank" rel="noreferrer" title={f.name}>
                        <img src={url} alt={f.name} loading="lazy" />
                      </a>
                    ) : (
                      <a href={url} title={f.name} className="file-chip">
                        <Icon name="changes" /> {f.name}
                        <span className="muted"> {sizeOf(f.size)}</span>
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p>{item.text}</p>
        </li>
      );
    case "assistant":
      return (
        <li className="message assistant" aria-busy={item.streaming}>
          <span className="who">Agent</span>
          <Reply text={item.text} streaming={item.streaming} />
        </li>
      );
    case "tool":
      return (
        <li className={`tool${item.failed ? " failed" : ""}`}>
          <details open={item.pending && (item.live !== undefined || item.input === true)}>
            <summary>
              <span className="state">
                {item.pending ? "Running" : item.failed ? "Failed" : "Done"}
              </span>{" "}
              {item.action}
            </summary>
            {item.result !== undefined && <pre>{item.result}</pre>}
            {item.pending && item.live !== undefined && <LiveOutput text={item.live} />}
            {item.pending && item.input === true && item.call !== undefined && (
              <CommandInput call={item.call} />
            )}
          </details>
        </li>
      );
    case "notice":
      return <li className={`notice ${item.tone}`}>{item.text}</li>;
  }
}

/** A command's output as it comes, kept scrolled to its end unless the person scrolls up. */
function LiveOutput(props: { text: string }) {
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    const element = box.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [props.text]);
  return (
    <pre
      ref={box}
      className="tool-live"
      aria-live="off"
      aria-label="Output so far"
      onScroll={(event) => {
        const element = event.currentTarget;
        atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      }}
    >
      {props.text}
    </pre>
  );
}

/**
 * Writing to a running command: an answer to what it asks (a line, sent
 * with Enter), or the end of its input. What is written is not shown to the
 * model, and the box can hide it (a passphrase).
 */
function CommandInput(props: { call: string }) {
  const [text, setText] = useState("");
  const [hidden, setHidden] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const write = async (body: { text: string } | { end: true }) => {
    try {
      await post(`/api/input/${encodeURIComponent(props.call)}`, body);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <form
      className="command-input"
      onSubmit={(event) => {
        event.preventDefault();
        const line = text;
        setText("");
        void write({ text: `${line}\n` });
      }}
    >
      <label>
        <input
          aria-label="Answer the command"
          type={hidden ? "password" : "text"}
          value={text}
          autoComplete="off"
          spellCheck={false}
          placeholder="Answer the command (Enter sends the line)"
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
      </label>
      <label className="hide-input">
        <input
          type="checkbox"
          checked={hidden}
          onChange={(event) => {
            setHidden(event.target.checked);
          }}
        />{" "}
        Hide
      </label>
      <button type="submit">Send</button>
      <button
        type="button"
        title="Close its input: the command reads the end of it"
        onClick={() => void write({ end: true })}
      >
        End input
      </button>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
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
  send: (text: string, files: readonly string[]) => Promise<void>;
  /** Orchestrator mode: the message becomes a run's request, planned for approval. */
  orchestrate: (text: string) => void;
  stop: () => void;
}) {
  const { inputRef, busy, state, act, reload, send, stop } = props;
  const [text, setText] = useState("");
  const attach = useAttachments(state.conversation.id);
  const [target, setTarget] = useState<"chat" | "orchestrator">(() =>
    sessionStorage.getItem("composer-target") === "orchestrator" ? "orchestrator" : "chat",
  );
  const aim = (to: "chat" | "orchestrator") => {
    setTarget(to);
    sessionStorage.setItem("composer-target", to);
  };
  const [models, setModels] = useState<readonly { id: string; name: string }[]>([]);
  // The agents switched on: another may go on with this conversation.
  const agents = (useProviderChecks().providers ?? []).filter((p) => p.enabled);
  const [mode, setMode] = useState(
    state.permissions.scope === "agent" ? "" : state.permissions.mode,
  );

  useEffect(() => {
    setMode(state.permissions.scope === "agent" ? "" : state.permissions.mode);
  }, [state.conversation.id, state.permissions.mode, state.permissions.scope]);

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
    const ready = attach.files.filter((f) => f.state === "ready").map((f) => f.name);
    if (message === "" && ready.length === 0) return;
    if (attach.files.some((f) => f.state === "sending")) return;
    if (target === "orchestrator") {
      if (message === "") return;
      setText("");
      props.orchestrate(message);
      return;
    }
    if (busy) return;
    setText("");
    attach.clear();
    void send(message, ready);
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
      <div className="segmented" role="group" aria-label="Send to">
        <button
          type="button"
          aria-pressed={target === "chat"}
          onClick={() => {
            aim("chat");
          }}
        >
          Chat
        </button>
        <button
          type="button"
          aria-pressed={target === "orchestrator"}
          onClick={() => {
            aim("orchestrator");
          }}
        >
          Orchestrator
        </button>
      </div>
      {attach.files.length > 0 && (
        <ul className="attached" aria-label="Files to send">
          {attach.files.map((f) => (
            <li key={f.key} className={f.state}>
              {f.preview ? <img src={f.preview} alt="" /> : <Icon name="changes" />}
              <span className="name" title={f.problem ?? f.name}>
                {f.name}
              </span>
              <span className="muted">
                {f.state === "sending"
                  ? "sending…"
                  : f.state === "failed"
                    ? f.problem
                    : sizeOf(f.size)}
              </span>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove ${f.name}`}
                onClick={() => {
                  attach.remove(f.key);
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className={`composer${attach.dragging ? " dropping" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onDragOver={(e) => {
          if (target === "chat" && e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            attach.setDragging(true);
          }
        }}
        onDragLeave={() => {
          attach.setDragging(false);
        }}
        onDrop={(e) => {
          attach.setDragging(false);
          if (target !== "chat" || e.dataTransfer.files.length === 0) return;
          e.preventDefault();
          attach.add(e.dataTransfer.files);
        }}
      >
        {target === "chat" && (
          <>
            <input
              ref={attach.picker}
              type="file"
              multiple
              hidden
              aria-label="Files to attach"
              onChange={(e) => {
                if (e.target.files) attach.add(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="round"
              aria-label="Attach files"
              title="Attach documents, images or data (or drop them here, or paste an image)"
              disabled={busy}
              onClick={() => {
                attach.picker.current?.click();
              }}
            >
              <Icon name="clip" />
            </button>
          </>
        )}
        <label htmlFor="message" className="hidden">
          Message
        </label>
        <textarea
          id="message"
          ref={inputRef}
          autoFocus
          rows={2}
          value={text}
          placeholder={
            target === "orchestrator"
              ? "Describe what to build: the leader plans it, you approve the plan…"
              : `Ask ${state.provider.name}…`
          }
          title="Enter sends · Shift+Enter adds a line"
          onChange={(e) => {
            setText(e.target.value);
          }}
          onKeyDown={keys}
          onPaste={(e) => {
            // A screenshot pasted is attached, as chat apps do.
            const pasted = [...e.clipboardData.files];
            if (target === "chat" && pasted.length > 0) {
              e.preventDefault();
              attach.add(pasted);
            }
          }}
        />
        {busy && target === "chat" ? (
          <button type="button" className="round" aria-label="Stop" onClick={stop}>
            <Icon name="stop" />
          </button>
        ) : (
          <button
            type="submit"
            className="round primary"
            aria-label={target === "orchestrator" ? "Plan it" : "Send"}
            disabled={
              (text.trim() === "" && !attach.files.some((f) => f.state === "ready")) ||
              attach.files.some((f) => f.state === "sending")
            }
          >
            <Icon name="send" />
          </button>
        )}
      </form>
      <div className="composer-bar">
        <label
          className="pick pick-agent"
          title="Another agent goes on with this conversation: it reads it first, which costs its tokens."
        >
          <span className="hidden">Agent</span>
          <select
            value={state.provider.id}
            disabled={busy}
            onChange={(e) => {
              const id = e.target.value;
              void act(async () => {
                await post("/api/model", { provider: id, conversation: true });
                await reload();
              });
            }}
          >
            {!agents.some((p) => p.id === state.provider.id) && (
              <option value={state.provider.id}>{state.provider.name}</option>
            )}
            {agents.map((p) => (
              <option
                key={p.id}
                value={p.id}
                disabled={p.id !== state.provider.id && p.ready === false}
              >
                {p.name}
                {p.ready === undefined
                  ? " (checking…)"
                  : p.problem && p.problem !== "quota"
                    ? ` (${PROBLEM_LABELS[p.problem]})`
                    : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="pick pick-model" title={state.provider.name}>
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
          <label className="pick pick-effort">
            <span className="hidden">Effort</span>
            <select
              value={state.effort ?? "default"}
              disabled={busy}
              onChange={(e) => {
                choose({ effort: e.target.value });
              }}
            >
              <option value="default">Default effort</option>
              {efforts.map((effort) => (
                <option key={effort} value={effort}>
                  {effort}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="pick pick-permissions">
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
