/// <reference lib="webworker" />
// The graph's layout (ForceAtlas2), off the page's thread: it gets the nodes
// and links, then sends the positions back every few steps until it settles.
// A file of the page's own origin: the page's policy allows no other workers.
import Graph from "graphology";
import forceAtlas2 from "graphology-layout-forceatlas2";

export interface LayoutInput {
  readonly nodes: readonly {
    readonly id: string;
    readonly x: number;
    readonly y: number;
    readonly size: number;
  }[];
  readonly links: readonly (readonly [string, string])[];
  /** Steps in all: more for larger graphs, within the time the page allows. */
  readonly steps: number;
}

export interface LayoutOutput {
  /** x, y of each node, in the order given. */
  readonly positions: Float32Array;
  readonly done: boolean;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (event: MessageEvent<LayoutInput>) => {
  const { nodes, links, steps } = event.data;
  const graph = new Graph({ multi: true, type: "undirected", allowSelfLoops: false });
  for (const n of nodes) graph.addNode(n.id, { x: n.x, y: n.y, size: n.size });
  for (const [a, b] of links) if (a !== b) graph.addEdge(a, b);
  // Sizes kept apart, so the cells do not cover each other; spread a little wider.
  const settings = {
    ...forceAtlas2.inferSettings(graph),
    slowDown: 3,
    adjustSizes: true,
    scalingRatio: 6,
  };
  const chunk = 10;
  const send = (done: boolean) => {
    const positions = new Float32Array(nodes.length * 2);
    nodes.forEach((n, i) => {
      positions[i * 2] = graph.getNodeAttribute(n.id, "x") as number;
      positions[i * 2 + 1] = graph.getNodeAttribute(n.id, "y") as number;
    });
    const message: LayoutOutput = { positions, done };
    scope.postMessage(message, [positions.buffer]);
  };
  for (let done = 0; done < steps; done += chunk) {
    forceAtlas2.assign(graph, { iterations: Math.min(chunk, steps - done), settings });
    send(done + chunk >= steps);
  }
};
