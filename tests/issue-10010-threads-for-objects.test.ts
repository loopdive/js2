// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10010: several threads share the passes of a loop that reads fields of an object which is the same in all passes, also
 * by getters and methods. What the loop takes the object for is asked once, in front of it.
 */
import { describeDivision } from "./helpers/threaded-programs.js";

/** Each choice uses the one before it in both arms. */
const CHAIN = Array.from({ length: 24 }, (_, n) => `const v${n + 1} = s.k > ${n} ? v${n} + 1 : v${n} * 3 - ${n};`).join(
  " ",
);

const COMMON = `
  const W = 200, H = 160, N = W * H;
  const out = new Float64Array(N);
  function hash() { let h = 7; for (let i = 0; i < N; i++) h = (h * 31 + (out[i] === out[i] ? out[i] * 8 : 5)) % 1000003; return h; }

  class Lens { constructor(k) { this.k = k; } get twice() { return this.k * 2; } }
  class Scene {
    constructor(w, h, lens) { this.w = w; this.h = h; this.lens = lens; this.seen = 0; }
    at(x, y) { return x * this.w - y; }
    get area() { return this.w * this.h; }
  }
  const scene = new Scene(W, H, new Lens(3));
  function drawLens(s) { for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) out[y * s.w + x] = x * s.lens.k + s.lens.twice; }
  function drawAt(s) { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = s.at(x, y) + s.area; }
  function drawModule() { for (let y = 0; y < scene.h; y++) for (let x = 0; x < scene.w; x++) out[y * scene.w + x] = y - x; }
  function drawSeen(s) { for (let i = 0; i < N; i++) { out[i] = s.seen + i; s.seen = i & 3; } }

  class Shape { constructor(k) { this.k = k; } get size() { return this.k; } }
  class Square extends Shape { constructor(k) { super(k); this.side = 9; } get size() { return this.k * this.side; } }
  function drawSize(s) { for (let i = 0; i < N; i++) out[i] = s.size + i * s.k; }

  class Camera { constructor(k) { this.k = k; } get power() { return this.k; } }
  class Zoom extends Camera { constructor(k, lens) { super(k); this.lens = lens; } get power() { return this.lens.k; } }
  function drawPower(c) { for (let i = 0; i < N; i++) out[i] = c.power * i; }

  class Flat { constructor(k) { this.k = k; } at(x) { return 1; } }
  class Steep extends Flat { constructor(k) { super(k); } at(x) { return x * 3; } }
  class Ground { constructor(k, slope) { this.k = k; this.slope = slope; } }
  function drawSlope(g) { for (let i = 0; i < N; i++) { const x = i * 2; const v = g.k > 2 ? g.slope.at(x) : 0; const u = g.k > 1 ? v : 5; out[i] = u + i; } }
  function drawLow(g) { for (let i = 0; i < N; i++) { const x = i * 2; const v = g.k > 2 ? g.slope.at(x) : 0; if (v > 100) throw new RangeError("v" + i); out[i] = i; } }
  function low(slope) { try { drawLow(new Ground(4, slope)); } catch (error) { return error.message === "v17" ? hash() : -2; } return hash() + 1; }
  function drawLast(g) { for (let i = 0; i < N; i++) { const x = N - 1 - i; const v = g.k > 2 ? g.slope.at(x) : 0; const at = i * 3 + v - (N - 1) * 2; if (at >= 0 && at < N) out[at] = i; } }

  class Late { constructor(k) { this.k = k; } }
  function drawLate(s) { for (let i = 0; i < N; i++) if (s === undefined) out[i] = i; else out[i] = s.k + i; }

  class Any { constructor(k) { this.k = k; } }
  function drawAny(s) { for (let i = 0; i < N; i++) out[i] = s.k * i; }

  function drawChecked(s) { for (let i = 0; i < N; i++) { if (s.k < 0) throw new RangeError("k" + i); out[i] = s.k - i; } }
  function drawCheckedLater(s) { for (let i = 0; i < N; i++) { if (i > 9) { if (s.k >= 0) out[i] = s.k + i; else throw new RangeError("k" + i); } } }
  function checked(draw, k) { try { draw(new Late(k)); } catch (error) { return error.message === "k0" ? -1 : error.message === "k10" ? hash() : -2; } return hash(); }

  class Box { constructor(k) { this.k = k; } }
  function drawBox(b, n) { for (let i = 0; i < n; i++) out[i] = b.k + i; }
  function drawChain(s) { for (let i = 0; i < N; i++) { const v0 = s.k; ${CHAIN} out[i] = v24 + i; } }
  function drawAside(b) { for (let i = 0; i < N; i++) { let t = 1; const v = b.k > 9 ? 3 : ((t = i), 2); out[i] = v * t; } }
  function drawBoxes(b, c) { for (let i = 0; i < N; i++) out[i] = b.k * i - c.k; }`;

/** Several threads run one loop of each. */
const DIVIDED: Record<string, string> = {
  "fields, also of an object in a field": "drawLens(new Scene(W, H, new Lens(1.5))); return hash();",
  "a method and a getter": "drawAt(new Scene(199, 2, new Lens(0))); return hash();",
  "an object of the module": "drawModule(); return hash();",
  "an object of a class that extends another one": "drawSize(new Square(3)); return hash();",
  "an object of the class that others extend": "drawSize(new Shape(3)); return hash();",
  "an object that may be missing": "drawLate(new Late(4)); return hash();",
  "an error that no pass throws": "return checked(drawChecked, 4);",
  "an error that no pass throws behind another condition": "return checked(drawCheckedLater, 4);",
  "two objects": "drawBoxes(new Box(3), new Box(0.5)); return hash();",
  "many choices that build on each other": "drawChain(new Box(6)); return hash();",
  "a choice that a method of another class is part of": "drawSlope(new Ground(4, new Flat(3))); return hash();",
  "a choice that this method is part of": "drawSlope(new Ground(4, new Steep(3))); return hash();",
  "a choice that writes a variable on the side": "drawAside(new Box(6)); return hash();",
  "one object twice": "const b = new Box(0.25); drawBoxes(b, b); return hash();",
};

const UNDIVIDED: Record<string, string> = {
  "an object in a field that only one of the classes has":
    "for (const c of [new Camera(5), new Zoom(2, new Lens(3))]) drawPower(c); return hash();",
  "an error by a number that a method computes": "return low(new Flat(3)) * 2 + low(new Steep(3));",
  "one element that all passes store, by what a method computes":
    "drawLast(new Ground(4, new Flat(3))); drawLast(new Ground(4, new Steep(3))); return out[N - 1];",
  "an object that is missing": "drawLate(undefined); return hash();",
  "an error that the first pass throws": "return checked(drawChecked, -4);",
  "an error that a later pass throws": "return checked(drawCheckedLater, -4);",
  "a field that a pass writes": "const s = new Scene(W, H, scene.lens); drawSeen(s); return hash() + s.seen;",
  "a field with a string": 'drawAny(new Any("3")); drawAny(new Any(undefined)); return hash();',
  "a loop that never gets to read the object": "drawBox(undefined, 0); return hash();",
  "few passes over an object": "drawBox(new Box(2), 30); return hash();",
};

describeDivision("#10010 loops over objects for several threads", COMMON, DIVIDED, UNDIVIDED);
