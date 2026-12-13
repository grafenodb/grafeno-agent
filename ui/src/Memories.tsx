import { lazy, Suspense, useEffect, useState } from "react";
import { get } from "./api.js";
import { useRemembered } from "./remembered.js";
import type { ServerState } from "./conversation.js";
import { Memory } from "./Memory.js";
import type { MemoryGraphData } from "./MemoryGraph.js";

// The drawing (WebGL and its layout) loads only when a memory is opened.
const MemoryGraph = lazy(() =>
  import("./MemoryGraph.js").then((m) => ({ default: m.MemoryGraph })),
);

interface Project {
  readonly name: string;
  readonly path: string;
}

/** A memory to open: a project's, or (path null) the one outside projects. */
interface Chosen {
  readonly name: string;
  readonly path: string | null;
}

/**
 * The memories: each project's, and the one the conversations outside
 * projects share. Only the one opened is read and drawn.
 */
export function Memories(props: {
  state: ServerState;
  act: (run: () => Promise<unknown>) => Promise<void>;
}) {
  const { state, act } = props;
  const [projects, setProjects] = useRemembered<readonly Project[]>("memory.projects");
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [graph, setGraph] = useState<MemoryGraphData | { error: string } | undefined>();

  useEffect(() => {
    const read = () => {
      void get<{ projects: Project[] }>("/api/projects").then(
        (answer) => {
          setProjects(answer.projects);
          // A memory whose project left the list is no longer shown.
          setChosen((open) =>
            open?.path && !answer.projects.some((p) => p.path === open.path) ? null : open,
          );
        },
        () => {
          setProjects([]);
        },
      );
    };
    read();
    window.addEventListener("projects-changed", read);
    return () => {
      window.removeEventListener("projects-changed", read);
    };
  }, []);

  useEffect(() => {
    if (chosen === null) return;
    let live = true;
    setGraph(undefined);
    const query = new URLSearchParams({ project: chosen.path ?? "" });
    get<MemoryGraphData>(`/api/memory/graph?${query.toString()}`).then(
      (read) => {
        if (live) setGraph(read);
      },
      (error: unknown) => {
        if (live) setGraph({ error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [chosen]);

  // The conversation's own memory: its palace and search work on it.
  const outside = state.home === true && state.inProject !== true;
  const current = (c: Chosen) => (c.path === null ? outside : !outside && c.path === state.path);

  if (chosen === null) {
    return (
      <section className="memories" aria-labelledby="memories-heading">
        <h2 id="memories-heading">Memories</h2>
        <p className="muted">
          Each project keeps its own memory, shared by its conversations; the conversations outside
          projects share another.
        </p>
        {projects === undefined ? (
          <p role="status">Listing the projects…</p>
        ) : (
          <ul className="memory-list" aria-label="Memories">
            {projects.map((p) => (
              <li key={p.path}>
                <button
                  type="button"
                  className="card memory-card"
                  onClick={() => {
                    setChosen({ name: p.name, path: p.path });
                  }}
                >
                  <strong>{p.name}</strong>
                  <span className="muted" title={p.path}>
                    {p.path}
                  </span>
                </button>
              </li>
            ))}
            <li>
              <button
                type="button"
                className="card memory-card"
                onClick={() => {
                  setChosen({ name: "No project", path: null });
                }}
              >
                <strong>No project</strong>
                <span className="muted">The conversations outside projects</span>
              </button>
            </li>
          </ul>
        )}
      </section>
    );
  }

  return (
    <section className="memories" aria-labelledby="memory-heading">
      <div className="memory-head">
        <button
          type="button"
          className="ghost"
          onClick={() => {
            setChosen(null);
          }}
        >
          ← Memories
        </button>
        <h2 id="memory-heading">{chosen.name}</h2>
      </div>
      {graph === undefined ? (
        <p role="status">Reading the memory…</p>
      ) : "error" in graph ? (
        <p role="alert">The memory could not be read: {graph.error}</p>
      ) : graph.nodes.length === 0 ? (
        <p>Nothing remembered here yet.</p>
      ) : (
        <Suspense fallback={<p role="status">Loading the drawing…</p>}>
          <MemoryGraph data={graph} project={chosen.path} />
        </Suspense>
      )}
      {current(chosen) && (
        <details className="memory-tools">
          <summary>Palace, search and health</summary>
          <Memory act={act} />
        </details>
      )}
    </section>
  );
}
