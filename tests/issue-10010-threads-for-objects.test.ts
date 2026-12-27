// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10010: several threads share the passes of a loop that reads fields of an object which is the same in all passes, also
 * by getters and methods. What the loop takes the object for is asked once, in front of it.
 */
import { describeDivision } from "./helpers/threaded-programs.js";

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

  class Late { constructor(k) { this.k = k; } }
  function drawLate(s) { for (let i = 0; i < N; i++) if (s === undefined) out[i] = i; else out[i] = s.k + i; }

  class Any { constructor(k) { this.k = k; } }
  function drawAny(s) { for (let i = 0; i < N; i++) out[i] = s.k * i; }

  function drawChecked(s) { for (let i = 0; i < N; i++) { if (s.k < 0) throw new RangeError("k" + i); out[i] = s.k - i; } }
  function checked(k) { try { drawChecked(new Late(k)); } catch (error) { return error.message === "k0" ? -1 : -2; } return hash(); }

  class Box { constructor(k) { this.k = k; } }
  function drawBox(b, n) { for (let i = 0; i < n; i++) out[i] = b.k + i; }
  function drawBoxes(b, c) { for (let i = 0; i < N; i++) out[i] = b.k * i - c.k; }`;

/** Several threads run one loop of each. */
const DIVIDED: Record<string, string> = {
  "fields, also of an object in a field": "drawLens(new Scene(W, H, new Lens(1.5))); return hash();",
  "a method and a getter": "drawAt(new Scene(199, 2, new Lens(0))); return hash();",
  "an object of the module": "drawModule(); return hash();",
  "an object of a class that extends another one": "drawSize(new Square(3)); return hash();",
  "an object of the class that others extend": "drawSize(new Shape(3)); return hash();",
  "an object that may be missing": "drawLate(new Late(4)); return hash();",
  "an error that no pass throws": "return checked(4);",
  "two objects": "drawBoxes(new Box(3), new Box(0.5)); return hash();",
  "one object twice": "const b = new Box(0.25); drawBoxes(b, b); return hash();",
};

const UNDIVIDED: Record<string, string> = {
  "an object in a field that only one of the classes has":
    "for (const c of [new Camera(5), new Zoom(2, new Lens(3))]) drawPower(c); return hash();",
  "an object that is missing": "drawLate(undefined); return hash();",
  "an error that the first pass throws": "return checked(-4);",
  "a field that a pass writes": "const s = new Scene(W, H, scene.lens); drawSeen(s); return hash() + s.seen;",
  "a field with a string": 'drawAny(new Any("3")); drawAny(new Any(undefined)); return hash();',
  "a loop that never gets to read the object": "drawBox(undefined, 0); return hash();",
  "few passes over an object": "drawBox(new Box(2), 30); return hash();",
};

describeDivision("#10010 loops over objects for several threads", COMMON, DIVIDED, UNDIVIDED);
