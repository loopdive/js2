// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8503 — on the Prepared path a `let` that a closure captures lives in one cell, whichever side writes it. A `let` its
// own function reassigned used to get a slot of that function instead, which no closure can capture.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

it(
  "shows a closure the writes of the function that declares the let, before and after the closure is made",
  async () =>
    agrees(`function call(f) { return f("a"); }
function before(s) { let arg = s; arg = "T" + s; return call(() => arg); }
function after(s) { let n = 0, b = false, u, l = null; const f = () => [n, b, u, l].join(); n++; n += 2; b = true; if (s) u = "x"; l = s; return f(); }
function both() { let n = 1; const a = () => n, w = (v) => { n = v; }; n = 3; const x = a(); w(9); n++; return x + "" + a() + n + typeof n; }
function deep() { let n = 1; const f = () => () => n; n = 2; const h = f(); n = 3; return h(); }
function flow(s) { let v = 1; switch (s) { case 1: v = 2; break; default: v = 3; }
  try { v = v + 1; throw 1; } catch (e) { v = v + e; } finally { v = v * 2; }
  let i = 0; const f = () => v + i; while (i < 5) i++; return f(); }
var out = [before("1"), after(1), after(0), both(), deep(), flow(1), flow(2), call((s) => { let t = s; t = t + "b"; return call(() => t); })].join("~");`),
  SLOW,
);

it(
  "makes a new cell per iteration of a loop body, and one for each leaf of a pattern",
  async () =>
    agrees(`function loop() { const fs = []; for (const v of [1, 2]) { let n = v; fs.push(() => n++); n += 10; }
  return [fs[0](), fs[0](), fs[1]()].join(); }
function leaves(o, p) { let { a, x: { c } } = o, [d, e = 2] = p; a = a + 1; c += "z"; [d, e] = [e, d]; return (() => [a, c, d, e].join())(); }
var out = loop() + "~" + leaves({ a: 1, x: { c: "q" } }, [7]);`),
  SLOW,
);

it(
  "is shared with an accessor, whatever its value, and with the closures of a constructor and a method",
  async () =>
    agrees(`function acc() { let v = 1, s = "a"; const o = { get a() { return v; }, set a(x) { v = x; }, get s() { return s; } };
  o.a = 5; v++; s += "b"; return o.a + v + o.s; }
class C { constructor() { let n = 1; this.f = () => n; n = 2; } m() { let n = 3; const f = () => n; n = 4; return f(); } }
var c = new C(), out = acc() + "~" + c.f() + c.m();`),
  SLOW,
);
