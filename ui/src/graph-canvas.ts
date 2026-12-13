// A graph drawn by the GPU (WebGL2), in Grafeno Studio's look: memories as
// hexagonal cells (a tint of their color, a rim, a bright core), group facts
// as diamonds, engrams as rings around their members; facts as fine lines.
// Labels are drawn on a 2D canvas above, in screen space, so they stay crisp.

/** How a point is drawn. */
export const SHAPE = { cell: 0, diamond: 1, ring: 2 } as const;

export interface CanvasNode {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly size: number;
  readonly shape: number;
}

export interface CanvasEdge {
  readonly from: number;
  readonly to: number;
  /** Ended facts and a group fact's lines are fainter. */
  readonly faint: boolean;
}

export interface Palette {
  readonly panel: string;
  readonly text: string;
  readonly muted: string;
  readonly accent: string;
  readonly font: string;
}

/** What is lit: the chosen node, those near it, and those in an engram with it. */
export interface Focus {
  readonly node: number;
  readonly near: ReadonlySet<number>;
  readonly engram: ReadonlySet<number>;
}

const NODE_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPosition;
layout(location=1) in float aSize;
layout(location=2) in vec4 aColor;
layout(location=3) in float aShape;
uniform vec3 uView;
uniform vec2 uViewport;
out vec2 vLocal;
out vec4 vColor;
flat out float vShape;
void main() {
  int vertex = gl_VertexID;
  vec2 local = vec2((vertex == 1 || vertex == 3) ? 1.0 : -1.0, vertex >= 2 ? 1.0 : -1.0);
  float size = max(aSize * uView.z, aShape == 2.0 ? 6.0 : 2.5);
  vec2 screen = aPosition * uView.z + uView.xy + local * size;
  gl_Position = vec4(screen.x / uViewport.x * 2.0 - 1.0, 1.0 - screen.y / uViewport.y * 2.0, 0.0, 1.0);
  vLocal = local;
  vColor = aColor;
  vShape = aShape;
}`;

const NODE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vLocal;
in vec4 vColor;
flat in float vShape;
uniform vec4 uPanel;
out vec4 outColor;
void main() {
  vec4 color;
  if (vShape == 2.0) {
    // An engram: a ring around its member.
    float r = length(vLocal);
    if (r > 1.0 || r < 0.78) discard;
    color = vColor;
  } else if (vShape == 1.0) {
    // A group fact: a diamond, its rim in its color and a cross inside.
    float d = abs(vLocal.x) + abs(vLocal.y);
    if (d > 1.0) discard;
    bool rim = d > 0.82;
    bool cross = abs(vLocal.x) < 0.07 || abs(vLocal.y) < 0.07;
    color = rim || cross ? vColor : mix(uPanel, vColor, 0.22);
  } else {
    // A memory: a hexagonal cell, as graphene's.
    vec2 p = abs(vLocal);
    float side = 1.0 - p.x * 0.57735027;
    if (p.x > 0.87 || p.y > side) discard;
    float border = min(0.87 - p.x, side - p.y);
    float core = 1.0 - smoothstep(0.25, 0.34, length(vLocal));
    vec4 cell = mix(uPanel, vColor, 0.2);
    vec4 rim = mix(vColor, vec4(1.0), 0.06);
    vec4 atom = mix(vColor, vec4(1.0), 0.18);
    color = border < 0.09 ? rim : mix(cell, atom, core);
  }
  outColor = vec4(color.rgb, color.a * vColor.a);
}`;

// A fact: a thin quad from one end to the other, so its width is the same everywhere.
const EDGE_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec4 aEnds;
layout(location=1) in vec4 aColor;
layout(location=2) in float aWidth;
uniform vec3 uView;
uniform vec2 uViewport;
out vec4 vColor;
void main() {
  vec2 a = aEnds.xy * uView.z + uView.xy;
  vec2 b = aEnds.zw * uView.z + uView.xy;
  vec2 along = b - a;
  float len = max(length(along), 0.0001);
  vec2 normal = vec2(-along.y, along.x) / len;
  int vertex = gl_VertexID;
  vec2 screen = ((vertex == 1 || vertex == 3) ? b : a) + normal * aWidth * 0.5 * (vertex >= 2 ? 1.0 : -1.0);
  gl_Position = vec4(screen.x / uViewport.x * 2.0 - 1.0, 1.0 - screen.y / uViewport.y * 2.0, 0.0, 1.0);
  vColor = aColor;
}`;

const EDGE_FRAGMENT = `#version 300 es
precision highp float;
in vec4 vColor;
out vec4 outColor;
void main() { outColor = vColor; }`;

function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("WebGL: no shader");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(shader) ?? "WebGL: shader failed");
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program) ?? "WebGL: program failed");
  return program;
}

/** A CSS color as RGBA from 0 to 1. */
export function rgba(value: string, alpha = 1): [number, number, number, number] {
  const hex = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(hex))
    return [
      Number.parseInt(hex.slice(1, 3), 16) / 255,
      Number.parseInt(hex.slice(3, 5), 16) / 255,
      Number.parseInt(hex.slice(5, 7), 16) / 255,
      alpha,
    ];
  if (/^#[0-9a-f]{3}$/i.test(hex))
    return [1, 2, 3]
      .map((i) => Number.parseInt(hex.charAt(i).repeat(2), 16) / 255)
      .concat(alpha) as [number, number, number, number];
  const rgb = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(hex);
  return rgb
    ? [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255, alpha]
    : [0.55, 0.6, 0.65, alpha];
}

export class GraphCanvas {
  readonly #gl: WebGL2RenderingContext;
  readonly #canvas: HTMLCanvasElement;
  readonly #labels: HTMLCanvasElement;
  readonly #ctx: CanvasRenderingContext2D;
  readonly #nodeProgram: WebGLProgram;
  readonly #edgeProgram: WebGLProgram;
  readonly #nodeVao: WebGLVertexArrayObject;
  readonly #edgeVao: WebGLVertexArrayObject;
  readonly #buffers: Record<"position" | "size" | "color" | "shape" | "edge", WebGLBuffer>;
  readonly #observer: ResizeObserver;
  #palette: Palette;
  #nodes: readonly CanvasNode[] = [];
  #edges: readonly CanvasEdge[] = [];
  #positions: Float32Array = new Float32Array(0);
  #degree = new Int32Array(0);
  #focus: Focus | null = null;
  #hover = -1;
  #view = { x: 0, y: 0, k: 1 };
  #width = 1;
  #height = 1;
  #frame = 0;
  #fitted = false;
  /** Called with a node's index when it is clicked; -1 for the empty background. */
  onPick: (index: number) => void = () => undefined;

  constructor(container: HTMLElement, palette: Palette) {
    this.#palette = palette;
    this.#canvas = document.createElement("canvas");
    this.#labels = document.createElement("canvas");
    for (const c of [this.#canvas, this.#labels]) {
      c.style.position = "absolute";
      c.style.inset = "0";
      c.style.width = "100%";
      c.style.height = "100%";
      container.append(c);
    }
    this.#labels.style.pointerEvents = "none";
    const gl = this.#canvas.getContext("webgl2", { antialias: true, premultipliedAlpha: false });
    const ctx = this.#labels.getContext("2d");
    if (!gl || !ctx) throw new Error("This browser cannot draw with WebGL2.");
    this.#gl = gl;
    this.#ctx = ctx;
    this.#nodeProgram = compile(gl, NODE_VERTEX, NODE_FRAGMENT);
    this.#edgeProgram = compile(gl, EDGE_VERTEX, EDGE_FRAGMENT);
    const buffer = () => {
      const b = gl.createBuffer();
      return b;
    };
    this.#buffers = {
      position: buffer(),
      size: buffer(),
      color: buffer(),
      shape: buffer(),
      edge: buffer(),
    };
    this.#nodeVao = gl.createVertexArray();
    gl.bindVertexArray(this.#nodeVao);
    const instanced = (location: number, b: WebGLBuffer, size: number) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(location, 1);
    };
    instanced(0, this.#buffers.position, 2);
    instanced(1, this.#buffers.size, 1);
    instanced(2, this.#buffers.color, 4);
    instanced(3, this.#buffers.shape, 1);
    this.#edgeVao = gl.createVertexArray();
    gl.bindVertexArray(this.#edgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffers.edge);
    for (const [location, size, offset] of [
      [0, 4, 0],
      [1, 4, 16],
      [2, 1, 32],
    ] as const) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 36, offset);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.bindVertexArray(null);

    this.#observer = new ResizeObserver(() => {
      this.#resize(container);
    });
    this.#observer.observe(container);
    this.#resize(container);
    this.#listen();
  }

  set palette(palette: Palette) {
    this.#palette = palette;
    this.draw();
  }

  /** The graph: its points (with positions to start from) and its lines. */
  setGraph(nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], positions: Float32Array) {
    this.#nodes = nodes;
    this.#edges = edges;
    this.#positions = positions;
    this.#degree = new Int32Array(nodes.length);
    for (const e of edges) {
      this.#degree[e.from] = (this.#degree[e.from] ?? 0) + 1;
      this.#degree[e.to] = (this.#degree[e.to] ?? 0) + 1;
    }
    this.#fitted = false;
    this.draw();
  }

  /** New positions from the layout. */
  setPositions(positions: Float32Array) {
    this.#positions = positions;
    if (!this.#fitted) this.fit();
    this.draw();
  }

  setFocus(focus: Focus | null) {
    this.#focus = focus;
    this.draw();
  }

  /** The whole graph in view. */
  fit() {
    const n = this.#nodes.length;
    if (n === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = this.#positions[i * 2] ?? 0;
      const y = this.#positions[i * 2 + 1] ?? 0;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const pad = 60;
    const k = Math.min(
      (this.#width - pad * 2) / Math.max(maxX - minX, 1),
      (this.#height - pad * 2) / Math.max(maxY - minY, 1),
      4,
    );
    this.#view = {
      k,
      x: this.#width / 2 - ((minX + maxX) / 2) * k,
      y: this.#height / 2 - ((minY + maxY) / 2) * k,
    };
    this.#fitted = true;
    this.draw();
  }

  /** Brings a node to the middle, gently. */
  center(index: number) {
    const x = this.#positions[index * 2] ?? 0;
    const y = this.#positions[index * 2 + 1] ?? 0;
    const from = { ...this.#view };
    const k = Math.max(from.k, 1.2);
    const to = { k, x: this.#width / 2 - x * k, y: this.#height / 2 - y * k };
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 350);
      const e = 1 - (1 - t) ** 3;
      this.#view = {
        k: from.k + (to.k - from.k) * e,
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e,
      };
      this.#draw();
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /** Redraws at the next frame (once, however often asked). */
  draw() {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#draw();
    });
  }

  destroy() {
    cancelAnimationFrame(this.#frame);
    this.#observer.disconnect();
    this.#canvas.remove();
    this.#labels.remove();
    this.#gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  #resize(container: HTMLElement) {
    const ratio = window.devicePixelRatio || 1;
    this.#width = Math.max(1, container.clientWidth);
    this.#height = Math.max(1, container.clientHeight);
    for (const c of [this.#canvas, this.#labels]) {
      c.width = Math.round(this.#width * ratio);
      c.height = Math.round(this.#height * ratio);
    }
    if (!this.#fitted) this.fit();
    this.draw();
  }

  /** The node under a point of the screen, or -1. */
  #pick(sx: number, sy: number): number {
    const { x, y, k } = this.#view;
    let best = -1;
    let bestDistance = Infinity;
    for (let i = 0; i < this.#nodes.length; i++) {
      const px = (this.#positions[i * 2] ?? 0) * k + x;
      const py = (this.#positions[i * 2 + 1] ?? 0) * k + y;
      const r = Math.max((this.#nodes[i]?.size ?? 0) * k, 5);
      const d = (px - sx) ** 2 + (py - sy) ** 2;
      if (d <= r * r && d < bestDistance) {
        best = i;
        bestDistance = d;
      }
    }
    return best;
  }

  #listen() {
    const canvas = this.#canvas;
    let drag: { x: number; y: number; moved: boolean } | null = null;
    canvas.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX, y: e.clientY, moved: false };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      const box = canvas.getBoundingClientRect();
      if (drag) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
        if (drag.moved) {
          this.#view.x += dx;
          this.#view.y += dy;
          drag.x = e.clientX;
          drag.y = e.clientY;
          this.draw();
        }
        return;
      }
      const hover = this.#pick(e.clientX - box.left, e.clientY - box.top);
      if (hover !== this.#hover) {
        this.#hover = hover;
        canvas.style.cursor = hover >= 0 ? "pointer" : "grab";
        this.draw();
      }
    });
    canvas.addEventListener("pointerup", (e) => {
      const box = canvas.getBoundingClientRect();
      if (drag && !drag.moved) this.onPick(this.#pick(e.clientX - box.left, e.clientY - box.top));
      drag = null;
    });
    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const box = canvas.getBoundingClientRect();
        const sx = e.clientX - box.left;
        const sy = e.clientY - box.top;
        const factor = Math.exp(-e.deltaY * 0.0015);
        const k = Math.min(20, Math.max(0.02, this.#view.k * factor));
        const ratio = k / this.#view.k;
        this.#view = {
          k,
          x: sx - (sx - this.#view.x) * ratio,
          y: sy - (sy - this.#view.y) * ratio,
        };
        this.draw();
      },
      { passive: false },
    );
  }

  /** How strongly a node shows: lit, near the lit one, or dimmed. */
  #alpha(i: number): number {
    const f = this.#focus;
    if (!f) return 1;
    return i === f.node || f.near.has(i) || f.engram.has(i) ? 1 : 0.12;
  }

  #draw() {
    const gl = this.#gl;
    const ratio = window.devicePixelRatio || 1;
    const n = this.#nodes.length;
    gl.viewport(0, 0, this.#canvas.width, this.#canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const view = [this.#view.x, this.#view.y, this.#view.k];
    const palette = this.#palette;
    const f = this.#focus;

    // The lines: the chosen one's in the accent color and wider, the rest muted.
    const edgeData = new Float32Array(this.#edges.length * 9);
    const muted = rgba(palette.muted);
    const accent = rgba(palette.accent);
    this.#edges.forEach((e, i) => {
      const touches = f !== null && (e.from === f.node || e.to === f.node);
      const color = touches ? accent : muted;
      const o = i * 9;
      edgeData[o] = this.#positions[e.from * 2] ?? 0;
      edgeData[o + 1] = this.#positions[e.from * 2 + 1] ?? 0;
      edgeData[o + 2] = this.#positions[e.to * 2] ?? 0;
      edgeData[o + 3] = this.#positions[e.to * 2 + 1] ?? 0;
      edgeData[o + 4] = color[0];
      edgeData[o + 5] = color[1];
      edgeData[o + 6] = color[2];
      edgeData[o + 7] = f ? (touches ? 0.95 : 0.06) : e.faint ? 0.45 : 0.75;
      edgeData[o + 8] = touches ? 2.2 : 1.4;
    });
    gl.useProgram(this.#edgeProgram);
    gl.uniform3fv(gl.getUniformLocation(this.#edgeProgram, "uView"), view);
    gl.uniform2f(gl.getUniformLocation(this.#edgeProgram, "uViewport"), this.#width, this.#height);
    gl.bindVertexArray(this.#edgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffers.edge);
    gl.bufferData(gl.ARRAY_BUFFER, edgeData, gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.#edges.length);

    // The points, and a ring around each one in an engram with the chosen.
    const rings = f ? [...f.engram] : [];
    const count = n + rings.length + (this.#hover >= 0 ? 1 : 0);
    const positions = new Float32Array(count * 2);
    const sizes = new Float32Array(count);
    const colors = new Float32Array(count * 4);
    const shapes = new Float32Array(count);
    const put = (slot: number, node: number, size: number, color: number[], shape: number) => {
      positions[slot * 2] = this.#positions[node * 2] ?? 0;
      positions[slot * 2 + 1] = this.#positions[node * 2 + 1] ?? 0;
      sizes[slot] = size;
      colors.set(color, slot * 4);
      shapes[slot] = shape;
    };
    let slot = 0;
    for (const ring of rings) {
      const node = this.#nodes[ring];
      if (node) put(slot++, ring, node.size * 1.55, rgba("#eab308", 0.9), SHAPE.ring);
    }
    for (let i = 0; i < n; i++) {
      const node = this.#nodes[i];
      if (!node) continue;
      const big = f?.node === i ? 1.35 : 1;
      put(slot++, i, node.size * big, rgba(node.color, this.#alpha(i)), node.shape);
    }
    if (this.#hover >= 0) {
      const node = this.#nodes[this.#hover];
      if (node) put(slot++, this.#hover, node.size * 1.45, accent, SHAPE.ring);
    }
    gl.useProgram(this.#nodeProgram);
    gl.uniform3fv(gl.getUniformLocation(this.#nodeProgram, "uView"), view);
    gl.uniform2f(gl.getUniformLocation(this.#nodeProgram, "uViewport"), this.#width, this.#height);
    gl.uniform4fv(gl.getUniformLocation(this.#nodeProgram, "uPanel"), rgba(palette.panel));
    gl.bindVertexArray(this.#nodeVao);
    for (const [buffer, data] of [
      [this.#buffers.position, positions],
      [this.#buffers.size, sizes],
      [this.#buffers.color, colors],
      [this.#buffers.shape, shapes],
    ] as const) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    }
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, slot);
    gl.bindVertexArray(null);

    this.#drawLabels(ratio);
  }

  /**
   * Labels below their points: the lit ones, else the best connected that
   * are large enough on screen and do not cover another label.
   */
  #drawLabels(ratio: number) {
    const ctx = this.#ctx;
    const { x, y, k } = this.#view;
    const palette = this.#palette;
    const f = this.#focus;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, this.#width, this.#height);
    ctx.font = `500 12px ${palette.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    const order = [...this.#nodes.keys()].sort(
      (a, b) => (this.#degree[b] ?? 0) - (this.#degree[a] ?? 0),
    );
    const taken: [number, number, number, number][] = [];
    const free = (l: number, t: number, r: number, b: number) =>
      !taken.some(([l2, t2, r2, b2]) => l < r2 && r > l2 && t < b2 && b > t2);
    let shown = 0;
    for (const i of order) {
      const node = this.#nodes[i];
      if (!node) continue;
      const lit = f !== null && (i === f.node || f.near.has(i) || f.engram.has(i));
      if (f && !lit) continue;
      const r = node.size * k;
      if (!lit && i !== this.#hover && (r < 5 || shown > 120)) continue;
      const px = (this.#positions[i * 2] ?? 0) * k + x;
      const py = (this.#positions[i * 2 + 1] ?? 0) * k + y + Math.max(r, 3) + 5;
      if (px < -100 || py < -30 || px > this.#width + 100 || py > this.#height + 30) continue;
      const text = node.label.length > 40 ? `${node.label.slice(0, 39)}…` : node.label;
      const w = ctx.measureText(text).width;
      const box: [number, number, number, number] = [
        px - w / 2 - 3,
        py - 1,
        px + w / 2 + 3,
        py + 15,
      ];
      if (i !== f?.node && i !== this.#hover && !free(...box)) continue;
      taken.push(box);
      shown++;
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = palette.panel;
      ctx.strokeText(text, px, py);
      ctx.fillStyle = i === f?.node || i === this.#hover ? palette.accent : palette.text;
      ctx.fillText(text, px, py);
    }
  }
}
