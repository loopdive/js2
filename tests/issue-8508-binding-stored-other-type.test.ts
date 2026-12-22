// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8508 — on the Prepared path a binding that a later store gives another type holds the dynamic value: a top-level
// `let` (a `var` did already), and a local of a function. A binding whose stores all have one type stays typed.
import { afterEach, expect, it, vi } from "vitest";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

it(
  "a top-level let takes a store of any type, from the program and from a function",
  async () =>
    agrees(`var O = { a: 1, s: "q", m() { return 3; } }, t = [];
function see(v) { t.push(typeof v + ":" + (v !== null && typeof v === "object" ? v.a : v)); }
function early() { return late; }
try { early(); } catch (e) { see(e instanceof ReferenceError); }
let late = "x"; late = 1; see(early());
let a = "x"; a = { a: 1 }; see(a); a = "y"; see(a + 1);
let b = 1; function setB() { b = "s"; } setB(); see(b);
let c = true; c = null; see(c); c = O; see(c);
let d = null; d = { a: 4 }; see(d); let e = undefined; e = 2; see(e);
let f = 1, g = "x"; [f, g] = [g, f]; see(f); see(g);
let h = 0; h = O.s; see(h); h = O.m(); see(h); let i = 0; for (i of ["p", "q"]); see(i);
let j = 1; j = function () { return 8; }; see(j());
var out = t.join();`),
  SLOW,
);

it(
  "a top-level let or const takes a first value of a union, or one the checker types and the program computes",
  async () =>
    agrees(`var O = { a: 1, s: "q", get g() { return true; }, m() { return 3; } };
const a = O.a, b = O.s, c = O.g, d = O.m(), e = [1, 2].length, f = O.a + 1, g = typeof O, h = "ab".charAt(1);
const j = O.a ? "p" : "q", k = O.a ? 1 : "z", l = O.a ? 5 : 6, m = O || 1;
let i = O.a; i++; function rd() { return [a, b, c, d, e, f, g, h, i, j, k, l, m.s].join(); }
var out = rd() + typeof a + typeof b + typeof c;`),
  SLOW,
);

it(
  "a local takes a store of another type, on one path or in a loop",
  async () =>
    agrees(`var t = [];
function see(v) { t.push(typeof v + ":" + (v !== null && typeof v === "object" ? v.a : v)); }
function one(c) { let v = 0; if (c) v = "s"; return v; }
function loop() { var v = 1; for (let i = 0; i < 3; i++) { if (i === 1) v = "s" + v; else v = v + 1; } return v; }
function kinds() { let b = true; see(b); b = 1; see(b); b++; see(b); let o = { a: 1 }; o = 2; see(o);
  let f = () => 5; see(f()); f = "g"; see(f); let n = 1; n = null; see(n); n = { a: 6 }; see(n); let z = true; z++; see(z); }
see(one(0)); see(one(1)); see(loop()); kinds();
var out = t.join();`),
  SLOW,
);

it(
  "bindings whose stores have one type stay typed",
  async () => {
    await yieldToRpc();
    const options = { ...runnerOptions(), emitWat: true } as Test262CompileOptions;
    const { wat = "" } = await compile(
      `let nTop = 1; nTop = nTop * 2; nTop++; let bTop = false; bTop = nTop > 2;
function f(n) { let nLoc = 0, bLoc = false; for (let i = 0; i < 3; i++) { nLoc = nLoc + i; bLoc = nLoc > 1; } return bLoc ? nLoc : 0; }
if (f(1) !== 3 || !bTop) throw 1;`,
      options,
    );
    const slots = [...wat.matchAll(/\(local \$\$slot_([nb]Loc) (\w+)\)/g)].map(([, name, type]) => `${name}:${type}`);
    expect(slots).toEqual(["nLoc:f64", "bLoc:i32"]);
    expect(wat).toMatch(/\(global \$\S*nTop\S* \(mut f64\)/);
    expect(wat).toMatch(/\(global \$\S*bTop\S* \(mut i32\)/);
  },
  SLOW,
);
