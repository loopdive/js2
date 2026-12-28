// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10028: several threads share the passes of a loop over typed arrays that a field holds, or that a method gets.
 */
import { describeDivision } from "./helpers/threaded-programs.js";

const COMMON = `
  const N = 32000, W = 200, H = 160;
  function mix(h, x) { return (h * 31 + (x === x ? x * 8 : 5)) % 1000003; }
  function hash(a) { let h = 7; for (let i = 0; i < a.length; i++) h = mix(h, a[i]); return h; }
  function hashFloats(a) { let h = 7; for (let i = 0; i < a.length; i++) h = mix(h, a[i]); return h; }
  function hashWords(a) { let h = 7; for (let i = 0; i < a.length; i++) h = mix(h, a[i]); return h; }

  class Signal {
    constructor(n) { this.n = n; this.input = new Float64Array(n); this.output = new Float64Array(n); }
    scale(k) { for (let i = 0; i < this.n; i++) this.output[i] = this.input[i] * k + i; }
    square() { for (let i = 0; i < this.output.length; i++) this.output[i] = this.output[i] * i + 1; }
    shift() { for (let i = 1; i < this.n; i++) this.output[i] = this.output[i - 1] + 1; }
    swap() { const input = this.input; this.input = this.output; this.output = input; }
  }
  function signal(n) { const s = new Signal(n); for (let i = 0; i < 40; i++) s.input[i] = i * 0.5; return s; }

  class Gain { constructor(k) { this.k = k; } apply(from, to) { for (let i = 0; i < N; i++) to[i] = from[i] * this.k + i; } }
  function floats() { const a = new Float32Array(N); for (let i = 0; i < 90; i++) a[i] = i * 0.1; return a; }

  class Grid {
    constructor(w, h) { this.w = w; this.h = h; this.cells = new Int32Array(w * h); this.next = new Int32Array(w * h); }
    step() { for (let y = 1; y < this.h - 1; y++) for (let x = 1; x < this.w - 1; x++) { const at = y * this.w + x; this.next[at] = this.cells[at] * 4 - this.cells[at - 1] - this.cells[at + this.w] + x; } }
    get(x, y) { return this.cells[y * this.w + x]; }
    draw(to) { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) to[y * W + x] = this.get(x, y) * 2 + 1; }
  }
  function grid() { const g = new Grid(W, H); for (let i = 0; i < 300; i++) g.cells[i * 7] = i; return g; }

  class Late { constructor() { this.data = null; } make() { this.data = new Float64Array(N); } fill() { for (let i = 0; i < N; i++) this.data[i] = i * 2; } }
  class Pair { constructor(a, b) { this.a = a; this.b = b; } run() { for (let i = 0; i < N; i++) { this.a[i] = i; this.b[i] = i * 2; } } }`;

/** Several threads run one loop of each. */
const DIVIDED: Record<string, string> = {
  "from one field to another": "const s = signal(N); s.scale(3); return hash(s.output);",
  "a field up to its length": "const s = signal(N); s.square(); return hash(s.output);",
  "fields that changed places": "const s = signal(N); s.swap(); s.scale(2); return hash(s.output) + hash(s.input);",
  "parameters of a method": "const to = floats(); new Gain(1.5).apply(floats(), to); return hashFloats(to);",
  "rows and columns": "const g = grid(); g.step(); return hashWords(g.next);",
  "a method that reads an element": "const to = new Float64Array(N); grid().draw(to); return hash(to);",
  "a field that was null": "const l = new Late(); l.make(); l.fill(); return hash(l.data);",
};

const UNDIVIDED: Record<string, string> = {
  "elements that an earlier pass stored": "const s = signal(N); s.shift(); return hash(s.output);",
  "one array in two fields": "const a = new Float64Array(N); new Pair(a, a).run(); return hash(a);",
  "a field that is null":
    "const l = new Late(); try { l.fill(); } catch (error) { return error instanceof TypeError ? 1 : 2; } return 3;",
  "a short array": "const s = signal(40); s.scale(3); return hash(s.output);",
};

describeDivision("#10028 loops over typed arrays in objects for several threads", COMMON, DIVIDED, UNDIVIDED);
