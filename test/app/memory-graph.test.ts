import { describe, expect, it } from "vitest";
import { readEngrams, readGraph } from "../../src/app/memory-graph.js";
import type { Config } from "../../src/config.js";

const config = {
  grafenoUrl: "http://127.0.0.1:7999",
  agentKey: "test-key",
  namespace: "shop",
} as unknown as Config;

const node = (id: string, props: Record<string, unknown> = {}) => ({
  id,
  labels: ["Memory"],
  props,
  sources: [],
  created_at: 1,
  updated_at: 1,
});
const fact = { props: {}, sources: [], valid_from: null, recorded_at: 1 };

/** Grafeno's lists, in pages of the size asked; the requests made, by path. */
function grafeno(data: { nodes: object[]; edges: object[]; hyperedges: object[] }) {
  const asked: string[] = [];
  const fetcher = (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    asked.push(`${url.pathname}${url.search}`);
    const kind = url.pathname.split("/").pop() ?? "";
    if (url.pathname.endsWith("/engrams")) {
      return Promise.resolve(
        Response.json([
          {
            id: "g1",
            members: ["a", "b"],
            strength: 0.9,
            effective: 0.7,
            activations: 3,
            last_activation: "2026-12-01T00:00:00Z",
            origin: "coactivation",
          },
        ]),
      );
    }
    const all = (data as Record<string, { id: string }[]>)[kind] ?? [];
    const after = url.searchParams.get("after");
    const limit = Number(url.searchParams.get("limit") ?? "100");
    const start = after === null ? 0 : all.findIndex((i) => i.id === after) + 1;
    const items = all.slice(start, start + limit);
    const next = items.length === limit ? (items.at(-1)?.id ?? null) : null;
    return Promise.resolve(Response.json({ items, next }));
  };
  return { fetch: fetcher, asked };
}

describe("readGraph", () => {
  it("reads the nodes, facts and group facts, with short titles", async () => {
    const { fetch } = grafeno({
      nodes: [
        node("a", { title: "Prices are in cents", importance: 0.8 }),
        node("b", { text: "First line\nsecond line" }),
        node("c"),
      ],
      edges: [
        {
          ...fact,
          id: "e1",
          label: "supports",
          from: "a",
          to: "b",
          valid_to: null,
          expired_at: null,
        },
        { ...fact, id: "e2", label: "old", from: "b", to: "c", valid_to: 5, expired_at: null },
      ],
      hyperedges: [
        {
          ...fact,
          id: "h1",
          label: "decided_in",
          participants: [{ node: "a", role: "decision" }, { node: "b" }, { node: "c" }],
          valid_to: null,
          expired_at: null,
        },
      ],
    });
    const graph = await readGraph(config, { fetch });
    expect(graph.namespace).toBe("shop");
    expect(graph.nodes).toEqual([
      { id: "a", labels: ["Memory"], title: "Prices are in cents", importance: 0.8 },
      { id: "b", labels: ["Memory"], title: "First line" },
      { id: "c", labels: ["Memory"], title: "Memory" },
    ]);
    expect(graph.edges).toEqual([
      { id: "e1", label: "supports", from: "a", to: "b", past: false },
      { id: "e2", label: "old", from: "b", to: "c", past: true },
    ]);
    expect(graph.hyperedges[0]?.members).toEqual([
      { node: "a", role: "decision" },
      { node: "b", role: "" },
      { node: "c", role: "" },
    ]);
    expect(graph.truncated).toBe(false);
  });

  it("reads page after page up to its limit, and says when it left some out", async () => {
    const many = Array.from({ length: 25 }, (_, i) => node(`n${String(i).padStart(2, "0")}`));
    const { fetch, asked } = grafeno({
      nodes: many,
      // A fact to a memory beyond the limit is not drawn.
      edges: [
        { ...fact, id: "e1", label: "x", from: "n00", to: "n24", valid_to: null, expired_at: null },
      ],
      hyperedges: [],
    });
    const graph = await readGraph(config, { fetch, limits: { nodes: 10 } });
    expect(graph.nodes).toHaveLength(10);
    expect(graph.edges).toEqual([]);
    expect(graph.truncated).toBe(true);
    expect(asked.some((p) => p.startsWith("/v1/shop/nodes"))).toBe(true);
  });
});

describe("readEngrams", () => {
  it("gives a memory's engrams with their strength now", async () => {
    const { fetch, asked } = grafeno({ nodes: [], edges: [], hyperedges: [] });
    expect(await readEngrams(config, "a", { fetch })).toEqual([
      { id: "g1", members: ["a", "b"], strength: 0.7, activations: 3, origin: "coactivation" },
    ]);
    expect(asked).toContain("/v1/shop/engrams?node=a");
  });
});
