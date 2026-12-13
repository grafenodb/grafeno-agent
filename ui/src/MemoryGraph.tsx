import { useEffect, useMemo, useRef, useState } from "react";
import type { LayoutInput, LayoutOutput } from "./layout-worker.js";
import { get } from "./api.js";
import { GraphCanvas, SHAPE, type CanvasEdge, type CanvasNode } from "./graph-canvas.js";

/** A memory's graph, as `/api/memory/graph` gives it. */
export interface MemoryGraphData {
  readonly namespace: string;
  readonly nodes: readonly {
    readonly id: string;
    readonly labels: readonly string[];
    readonly title: string;
    readonly importance?: number;
  }[];
  readonly edges: readonly {
    readonly id: string;
    readonly label: string;
    readonly from: string;
    readonly to: string;
    readonly past: boolean;
  }[];
  readonly hyperedges: readonly {
    readonly id: string;
    readonly label: string;
    readonly members: readonly { readonly node: string; readonly role: string }[];
    readonly past: boolean;
  }[];
  readonly truncated: boolean;
}

interface Engram {
  readonly id: string;
  readonly members: readonly string[];
  readonly strength: number;
  readonly activations: number;
  readonly origin: string;
  readonly reason?: string;
}

/** Colors for the kinds of memory, told apart in light and dark. */
const PALETTE = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#06b6d4",
  "#ec4899",
  "#84cc16",
  "#f97316",
  "#64748b",
];
const GROUP_COLOR = "#a855f7";
const ENGRAM_COLOR = "#eab308";

/** Each kind its own color, the commonest first; the rarest share grey. */
function kindColors(nodes: MemoryGraphData["nodes"]): Map<string, string> {
  const counted = new Map<string, number>();
  for (const n of nodes) {
    const kind = n.labels[0] ?? "Memory";
    counted.set(kind, (counted.get(kind) ?? 0) + 1);
  }
  const ranked = [...counted].sort((a, b) => b[1] - a[1]);
  return new Map(ranked.map(([kind], i) => [kind, PALETTE[i] ?? "#94a3b8"]));
}

/**
 * A memory drawn as Grafeno Studio draws it: memories as hexagonal cells by
 * kind, facts as lines, group facts (hyperedges) as diamonds joined to their
 * members, engrams as rings. Drawn by the GPU (WebGL2), laid out in a worker
 * so the page never hangs.
 */
export function MemoryGraph(props: { data: MemoryGraphData; project: string | null }) {
  const { data, project } = props;
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<GraphCanvas | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [engrams, setEngrams] = useState<readonly Engram[] | undefined>();
  const [laying, setLaying] = useState(false);
  const [query, setQuery] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const byId = useMemo(() => new Map(data.nodes.map((n) => [n.id, n])), [data]);
  const colors = useMemo(() => kindColors(data.nodes), [data]);
  const colorOf = (kind: string) => colors.get(kind) ?? "#94a3b8";

  /** The drawing's points: memories first, then a diamond per group fact. */
  const drawing = useMemo(() => {
    const index = new Map<string, number>();
    data.nodes.forEach((n, i) => index.set(n.id, i));
    const degree = new Int32Array(data.nodes.length + data.hyperedges.length);
    const edges: CanvasEdge[] = [];
    for (const e of data.edges) {
      const from = index.get(e.from);
      const to = index.get(e.to);
      if (from === undefined || to === undefined) continue;
      edges.push({ from, to, faint: e.past });
    }
    data.hyperedges.forEach((h, k) => {
      const hub = data.nodes.length + k;
      for (const m of h.members) {
        const to = index.get(m.node);
        if (to !== undefined) edges.push({ from: hub, to, faint: true });
      }
    });
    for (const e of edges) {
      degree[e.from] = (degree[e.from] ?? 0) + 1;
      degree[e.to] = (degree[e.to] ?? 0) + 1;
    }
    const nodes: CanvasNode[] = [
      ...data.nodes.map((n, i) => ({
        id: n.id,
        label: n.title,
        color: colors.get(n.labels[0] ?? "Memory") ?? "#94a3b8",
        size: Math.min(16, 5 + Math.sqrt(degree[i] ?? 0) * 1.8 + (n.importance ?? 0) * 3),
        shape: SHAPE.cell,
      })),
      ...data.hyperedges.map((h) => ({
        id: `hyperedge:${h.id}`,
        label: h.label,
        color: GROUP_COLOR,
        size: 4.5,
        shape: SHAPE.diamond,
      })),
    ];
    // Neighbors by index, to light the chosen one's.
    const near: Set<number>[] = nodes.map(() => new Set());
    for (const e of edges) {
      near[e.from]?.add(e.to);
      near[e.to]?.add(e.from);
    }
    return { nodes, edges, index, near };
  }, [data, colors]);

  // The drawing: made once per memory, then only restyled.
  useEffect(() => {
    const container = box.current;
    if (!container) return;
    const styles = getComputedStyle(document.documentElement);
    const css = (name: string, fallback: string) =>
      styles.getPropertyValue(name).trim() || fallback;
    let graph: GraphCanvas;
    try {
      graph = new GraphCanvas(container, {
        panel: css("--panel", "#111"),
        text: css("--fg", "#eee"),
        muted: css("--muted", "#889"),
        accent: css("--brand", "#5eead4"),
        font: styles.fontFamily || "system-ui",
      });
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      return;
    }
    canvas.current = graph;
    const { nodes, edges } = drawing;
    // A start on a disc, so the layout has room to unfold.
    const count = nodes.length;
    const spread = Math.sqrt(Math.max(count, 1)) * 12;
    const start = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const angle = i * 2.399963; // The golden angle: evenly spread.
      const r = spread * Math.sqrt((i + 0.5) / count);
      start[i * 2] = Math.cos(angle) * r;
      start[i * 2 + 1] = Math.sin(angle) * r;
    }
    graph.setGraph(nodes, edges, start);
    graph.onPick = (i) => {
      if (i < 0) {
        setChosen(null);
        return;
      }
      const node = nodes[i];
      if (!node) return;
      // A group fact opens its first member.
      if (node.shape === SHAPE.diamond) {
        const member = [...(drawing.near[i] ?? [])][0];
        setChosen(member === undefined ? null : (nodes[member]?.id ?? null));
      } else setChosen(node.id);
    };

    // The layout, off the page's thread (a worker); the drawing follows it as it settles.
    let worker: Worker | undefined;
    if (count > 1) {
      worker = new Worker(new URL("./layout-worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<LayoutOutput>) => {
        graph.setPositions(event.data.positions);
        if (event.data.done) {
          setLaying(false);
          graph.fit();
        }
      };
      const input: LayoutInput = {
        nodes: nodes.map((n, i) => ({
          id: String(i),
          x: start[i * 2] ?? 0,
          y: start[i * 2 + 1] ?? 0,
          size: n.size,
        })),
        links: edges.map((e) => [String(e.from), String(e.to)] as const),
        steps: count < 500 ? 400 : count < 2000 ? 250 : 120,
      };
      worker.postMessage(input);
      setLaying(true);
    }
    return () => {
      worker?.terminate();
      graph.destroy();
      canvas.current = null;
    };
  }, [drawing]);

  // The memory chosen: its neighbors, and its engrams (asked to Grafeno).
  useEffect(() => {
    const graph = canvas.current;
    if (!graph) return;
    const at = chosen === null ? undefined : drawing.index.get(chosen);
    if (at === undefined) {
      graph.setFocus(null);
      setEngrams(undefined);
      return;
    }
    const near = new Set(drawing.near[at]);
    // Through a group fact, its other members are near too.
    for (const n of [...near])
      if (drawing.nodes[n]?.shape === SHAPE.diamond)
        for (const m of drawing.near[n] ?? []) near.add(m);
    graph.setFocus({ node: at, near, engram: new Set() });
    graph.center(at);
    let live = true;
    setEngrams(undefined);
    const ask = new URLSearchParams({ node: chosen ?? "", project: project ?? "" });
    get<{ engrams: Engram[] }>(`/api/memory/engrams?${ask.toString()}`).then(
      (read) => {
        if (!live) return;
        setEngrams(read.engrams);
        const members = new Set<number>();
        for (const e of read.engrams)
          for (const m of e.members) {
            const i = drawing.index.get(m);
            if (i !== undefined && i !== at) members.add(i);
          }
        graph.setFocus({ node: at, near, engram: members });
      },
      () => {
        if (live) setEngrams([]);
      },
    );
    return () => {
      live = false;
    };
  }, [chosen, project, drawing]);

  const node = chosen === null ? undefined : byId.get(chosen);
  const facts =
    chosen === null
      ? []
      : data.edges.filter((e) => e.from === chosen || e.to === chosen).slice(0, 40);
  const groups =
    chosen === null ? [] : data.hyperedges.filter((h) => h.members.some((m) => m.node === chosen));
  const titleOf = (id: string) => byId.get(id)?.title ?? id.slice(0, 8);
  const kinds = useMemo(() => {
    const counted = new Map<string, number>();
    for (const n of data.nodes) {
      const k = n.labels[0] ?? "Memory";
      counted.set(k, (counted.get(k) ?? 0) + 1);
    }
    return [...counted].sort((a, b) => b[1] - a[1]).slice(0, PALETTE.length);
  }, [data]);

  const find = () => {
    const q = query.trim().toLowerCase();
    if (q === "") return;
    const hit = data.nodes.find((n) => n.title.toLowerCase().includes(q));
    if (hit) setChosen(hit.id);
  };

  return (
    <div className="memory-graph">
      <div className="graph-bar">
        <p className="muted" role="status">
          {data.nodes.length} memories · {data.edges.length} facts · {data.hyperedges.length} group
          facts
          {data.truncated ? " · the largest part, not all" : ""}
          {laying ? " · arranging…" : ""}
        </p>
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            find();
          }}
        >
          <input
            type="search"
            aria-label="Find a memory in the graph"
            placeholder="Find a memory"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
          />
        </form>
        <button
          type="button"
          className="mini-button"
          onClick={() => {
            canvas.current?.fit();
          }}
        >
          Fit
        </button>
      </div>
      <ul className="graph-legend" aria-label="Kinds of memory">
        {kinds.map(([kind, n]) => (
          <li key={kind}>
            <span className="mark cell" style={{ background: colorOf(kind) }} /> {kind} ({n})
          </li>
        ))}
        <li>
          <span className="mark diamond" style={{ background: GROUP_COLOR }} /> Group fact
        </li>
        <li>
          <span className="mark ring" style={{ borderColor: ENGRAM_COLOR }} /> In an engram with the
          chosen
        </li>
      </ul>
      {problem && <p role="alert">The graph cannot be drawn here: {problem}</p>}
      <div className="graph-area">
        <div
          ref={box}
          className="graph-canvas"
          role="img"
          aria-label={`The memory's graph: ${String(data.nodes.length)} memories`}
        />
        {node && (
          <aside className="graph-node" aria-labelledby="graph-node-title">
            <button
              type="button"
              className="icon-button close"
              aria-label="Close the memory"
              onClick={() => {
                setChosen(null);
              }}
            >
              ×
            </button>
            <h3 id="graph-node-title">{node.title}</h3>
            <p className="muted">{node.labels.join(" · ") || "Memory"}</p>
            {facts.length > 0 && (
              <>
                <h4>Facts</h4>
                <ul className="plain">
                  {facts.map((f) => {
                    const other = f.from === chosen ? f.to : f.from;
                    return (
                      <li key={f.id} className={f.past ? "past" : undefined}>
                        {f.from === chosen ? "→" : "←"} <em>{f.label}</em>{" "}
                        <button
                          type="button"
                          className="link"
                          onClick={() => {
                            setChosen(other);
                          }}
                        >
                          {titleOf(other)}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {groups.length > 0 && (
              <>
                <h4>Group facts</h4>
                <ul className="plain">
                  {groups.map((h) => (
                    <li key={h.id} className={h.past ? "past" : undefined}>
                      <em>{h.label}</em>: {h.members.map((m) => titleOf(m.node)).join(", ")}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <h4>Engrams</h4>
            {engrams === undefined ? (
              <p role="status">Reading…</p>
            ) : engrams.length === 0 ? (
              <p className="muted">In no engram yet.</p>
            ) : (
              <ul className="plain">
                {engrams.map((e) => (
                  <li key={e.id}>
                    {Math.round(e.strength * 100)}% · {e.origin} · {e.activations} uses:{" "}
                    {e.members
                      .filter((m) => m !== chosen)
                      .map((m) => titleOf(m))
                      .join(", ")}
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
