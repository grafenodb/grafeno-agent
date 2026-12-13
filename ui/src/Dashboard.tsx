import { useEffect } from "react";
import { get } from "./api.js";
import { useRemembered } from "./remembered.js";
import { UsageStats } from "./UsageStats.js";
import type { ServerState } from "./conversation.js";
import { PROBLEM_LABELS, useProviderChecks } from "./provider-checks.js";

interface Conversation {
  readonly id: string;
  readonly title: string;
  readonly updated?: string;
}

interface Project {
  readonly name: string;
  readonly path: string;
}

interface RunRow {
  readonly id: string;
  readonly request: string;
  readonly state: string;
  readonly tasks: number;
  readonly done: number;
  readonly live: boolean;
}

/**
 * The agent's home: where it stands at a glance (its agent, the providers,
 * the latest conversations and runs, the projects), and where to go next.
 */
export function Dashboard(props: {
  state: ServerState;
  newConversation: () => void;
  openConversations: () => void;
  open: (section: "runs" | "providers" | "memory") => void;
}) {
  const { state } = props;
  const { providers } = useProviderChecks();
  const [conversations, setConversations] = useRemembered<readonly Conversation[]>(
    `home.conversations:${state.path ?? ""}`,
  );
  const [projects, setProjects] = useRemembered<readonly Project[]>("home.projects");
  const [runs, setRuns] = useRemembered<readonly RunRow[]>("runs.list");

  useEffect(() => {
    void get<{ sessions: Conversation[] }>("/api/sessions").then(
      (read) => {
        setConversations(read.sessions);
      },
      () => {
        setConversations([]);
      },
    );
    void get<{ projects: Project[] }>("/api/projects").then(
      (read) => {
        setProjects(read.projects);
      },
      () => {
        setProjects([]);
      },
    );
    void get<{ runs: RunRow[] }>("/api/runs").then(
      (read) => {
        setRuns(read.runs);
      },
      () => {
        setRuns([]);
      },
    );
  }, []);

  const on = (providers ?? []).filter((p) => p.enabled);
  const ready = on.filter((p) => p.ready === true && p.problem !== "quota");
  return (
    <section className="dashboard" aria-labelledby="dashboard-heading">
      <div className="dashboard-head">
        <img src="/grafeno-mark.svg" width="56" height="56" alt="" />
        <div>
          <h2 id="dashboard-heading">Grafeno Agent</h2>
          <p className="muted">
            {state.provider.name} · {state.model}
            {state.home && !state.inProject ? " · no project" : ` · ${state.project}`}
          </p>
        </div>
        <div className="buttons start">
          <button type="button" className="primary" onClick={props.newConversation}>
            New conversation
          </button>
          <button
            type="button"
            onClick={() => {
              props.open("runs");
            }}
          >
            New run
          </button>
        </div>
      </div>
      <div className="dashboard-grid">
        <article className="card" aria-labelledby="dash-agents">
          <h3 id="dash-agents">Agents</h3>
          {providers === undefined ? (
            <p role="status">Listing the agents…</p>
          ) : (
            <>
              <p className="big">
                {ready.length} <span className="muted">ready of {on.length} switched on</span>
              </p>
              <ul className="plain">
                {[...ready, ...on.filter((p) => !ready.includes(p))].slice(0, 6).map((p) => (
                  <li key={p.id}>
                    {p.name}{" "}
                    <span className="muted">
                      {p.ready === undefined
                        ? "checking…"
                        : p.problem
                          ? PROBLEM_LABELS[p.problem]
                          : "ready"}
                    </span>
                  </li>
                ))}
              </ul>
              {on.length > 6 && <p className="muted">And {on.length - 6} more.</p>}
            </>
          )}
          <button
            type="button"
            className="link"
            onClick={() => {
              props.open("providers");
            }}
          >
            Providers and usage
          </button>
        </article>
        <article className="card" aria-labelledby="dash-conversations">
          <h3 id="dash-conversations">Latest conversations</h3>
          {conversations === undefined ? (
            <p role="status">Reading…</p>
          ) : conversations.length === 0 ? (
            <p className="muted">None yet.</p>
          ) : (
            <ul className="plain">
              {conversations.slice(0, 5).map((c) => (
                <li key={c.id}>{c.title || "New conversation"}</li>
              ))}
            </ul>
          )}
          <button type="button" className="link" onClick={props.openConversations}>
            Back to the conversation
          </button>
        </article>
        <article className="card" aria-labelledby="dash-runs">
          <h3 id="dash-runs">Runs</h3>
          {runs === undefined ? (
            <p role="status">Reading…</p>
          ) : runs.length === 0 ? (
            <p className="muted">No runs here yet.</p>
          ) : (
            <ul className="plain">
              {runs.slice(0, 4).map((r) => (
                <li key={r.id}>
                  {r.request.slice(0, 60)}{" "}
                  <span className="muted">
                    {r.done}/{r.tasks} · {r.live ? "live" : r.state}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            className="link"
            onClick={() => {
              props.open("runs");
            }}
          >
            All runs
          </button>
        </article>
        <article className="card" aria-labelledby="dash-memory">
          <h3 id="dash-memory">Memory and projects</h3>
          <p className="big">
            {projects?.length ?? "…"} <span className="muted">projects, each with its memory</span>
          </p>
          <p className="muted">
            Conversations outside projects share one memory; a project's conversations share its
            own.
          </p>
          <button
            type="button"
            className="link"
            onClick={() => {
              props.open("memory");
            }}
          >
            See the memory
          </button>
        </article>
      </div>
      <UsageStats
        providerName={(id) => providers?.find((p) => p.id === id)?.name ?? id}
        projectName={(folder) =>
          projects?.find((p) => p.path === folder)?.name ??
          folder.split(/[\\/]/).filter(Boolean).at(-1) ??
          folder
        }
      />
    </section>
  );
}
