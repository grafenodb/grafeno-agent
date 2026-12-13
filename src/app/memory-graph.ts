import { Grafeno } from "@grafenodb/client";
import type { Config } from "../config.js";

/** A memory, as the graph view draws it. */
export interface GraphNode {
  readonly id: string;
  readonly labels: readonly string[];
  /** What it says, short: its title, name or the start of its text. */
  readonly title: string;
  readonly importance?: number;
}

/** A fact between two memories. */
export interface GraphEdge {
  readonly id: string;
  readonly label: string;
  readonly from: string;
  readonly to: string;
  /** No longer true (invalidated), kept as history. */
  readonly past: boolean;
}

/** A fact among several memories at once, each in its role. */
export interface GraphHyperedge {
  readonly id: string;
  readonly label: string;
  readonly members: readonly { readonly node: string; readonly role: string }[];
  readonly past: boolean;
}

/** One memory: a namespace's nodes, facts and group facts, as far as the limits go. */
export interface MemoryGraph {
  readonly namespace: string;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly hyperedges: readonly GraphHyperedge[];
  /** Some were left out: the memory is larger than the view reads. */
  readonly truncated: boolean;
}

/** A group of memories recalled together, and how strong it is now. */
export interface GraphEngram {
  readonly id: string;
  readonly members: readonly string[];
  readonly strength: number;
  readonly activations: number;
  readonly origin: string;
  readonly reason?: string;
}

/** How much the view reads: enough to see the memory's shape without hanging the page. */
export const GRAPH_LIMITS: Readonly<Record<"nodes" | "edges" | "hyperedges", number>> = {
  nodes: 4000,
  edges: 12000,
  hyperedges: 3000,
};

const PAGE = 1000;

function client(config: Config, fetcher?: typeof fetch): Grafeno {
  return new Grafeno({
    url: config.grafenoUrl,
    token: config.agentKey,
    ...(fetcher ? { fetch: fetcher } : {}),
  });
}

/** Up to `limit` items, a page at a time; and whether there were more. */
async function pages<T extends { id: string }>(
  list: (options: { limit: number; after?: string }) => Promise<{
    items: T[];
    next: string | null;
  }>,
  limit: number,
): Promise<{ items: T[]; more: boolean }> {
  const items: T[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await list({
      limit: Math.min(PAGE, limit - items.length),
      ...(after === undefined ? {} : { after }),
    });
    items.push(...page.items);
    if (page.next === null || page.items.length === 0) return { items, more: false };
    if (items.length >= limit) return { items, more: true };
    after = page.next;
  }
}

/** What a memory says, short enough to label a point. */
function titleOf(props: Record<string, unknown>, labels: readonly string[]): string {
  for (const key of ["title", "name", "summary", "text", "content", "task"]) {
    const value = props[key];
    if (typeof value === "string" && value.trim() !== "") {
      const line = value.trim().split("\n")[0] ?? "";
      return line.length > 120 ? `${line.slice(0, 119)}…` : line;
    }
  }
  return labels[0] ?? "memory";
}

/** Reads a namespace's graph for the view: nodes first, then the facts among those read. */
export async function readGraph(
  config: Config,
  options: { fetch?: typeof fetch; limits?: Partial<typeof GRAPH_LIMITS> } = {},
): Promise<MemoryGraph> {
  const limits = { ...GRAPH_LIMITS, ...options.limits };
  const ns = client(config, options.fetch).namespace(config.namespace);
  const [nodes, edges, hyperedges] = await Promise.all([
    pages((o) => ns.listNodes(o), limits.nodes),
    pages((o) => ns.listEdges(o), limits.edges),
    pages((o) => ns.listHyperedges(o), limits.hyperedges),
  ]);
  const known = new Set(nodes.items.map((n) => n.id));
  // A fact is drawn only between memories the view has.
  const drawnEdges = edges.items.filter((e) => known.has(e.from) && known.has(e.to));
  const drawnGroups = hyperedges.items
    .map((h) => ({ ...h, participants: h.participants.filter((p) => known.has(p.node)) }))
    .filter((h) => h.participants.length >= 2);
  return {
    namespace: config.namespace,
    nodes: nodes.items.map((n) => {
      const importance = n.props.importance;
      return {
        id: n.id,
        labels: n.labels,
        title: titleOf(n.props, n.labels),
        ...(typeof importance === "number" ? { importance } : {}),
      };
    }),
    edges: drawnEdges.map((e) => ({
      id: e.id,
      label: e.label,
      from: e.from,
      to: e.to,
      past: e.expired_at !== null || e.valid_to !== null,
    })),
    hyperedges: drawnGroups.map((h) => ({
      id: h.id,
      label: h.label,
      members: h.participants.map((p) => ({ node: p.node, role: p.role ?? "" })),
      past: h.expired_at !== null || h.valid_to !== null,
    })),
    truncated:
      nodes.more ||
      edges.more ||
      hyperedges.more ||
      drawnEdges.length < edges.items.length ||
      drawnGroups.length < hyperedges.items.length,
  };
}

/** A memory's engrams, strongest first. */
export async function readEngrams(
  config: Config,
  node: string,
  options: { fetch?: typeof fetch } = {},
): Promise<GraphEngram[]> {
  const found = await client(config, options.fetch).namespace(config.namespace).engrams(node);
  return found.map((e) => ({
    id: e.id,
    members: e.members,
    strength: e.effective,
    activations: e.activations,
    origin: e.origin,
    ...(e.reason === undefined ? {} : { reason: e.reason }),
  }));
}
