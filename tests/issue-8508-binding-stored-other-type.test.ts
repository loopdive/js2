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

const KINDS = ["1", `"s"`, "true", "null", "undefined", "{ a: 2 }", "[3]", "() => 4"];
/** A `let` per ordered pair of kinds: created with the first, assigned the second, seen after each. */
const retypes = (omit?: string) =>
  KINDS.flatMap((first) => KINDS.filter((then) => then !== first).map((then) => [first, then] as const))
    .filter((pair) => pair.join() !== omit)
    .map(([first, then], i) => `let v${i} = ${first}; see(v${i}); v${i} = ${then}; see(v${i});`)
    .join("\n");

it(
  "every pair of kinds of value, at the top level and in a function",
  async () =>
    // `typeof` of a local that only holds an object literal or null is refused (#8492).
    agrees(`var t = [];
function see(v) { t.push(typeof v + ":" + (typeof v === "function" ? v() : v !== null && typeof v === "object" ? [v.a, v[0], v.length] : v)); }
${retypes()}
function f() { ${retypes("{ a: 2 },null")} }
f();
var out = t.join();`),
  SLOW,
);

it(
  "a top-level let takes a store from a function, a pattern, a loop head and a call",
  async () =>
    agrees(`var O = { a: 1, s: "q", m() { return 3; } }, t = [];
function see(v) { t.push(typeof v + ":" + (v !== null && typeof v === "object" ? v.a : v)); }
function early() { return late; }
try { early(); } catch (e) { see(e instanceof ReferenceError); }
let late = "x"; late = 1; see(early());
let b = 1; function setB() { b = "s"; } setB(); see(b);
let f = 1, g = "x"; [f, g] = [g, f]; see(f); see(g);
let h = 0; h = O.s; see(h); h = O.m(); see(h); let i = 0; for (i of ["p", "q"]); see(i);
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
function count() { let z = true; z++; return z; }
see(one(0)); see(one(1)); see(loop()); see(count());
var out = t.join();`),
  SLOW,
);

it(
  "bindings whose stores have one type stay typed, a const whose write throws too",
  async () => {
    await yieldToRpc();
    const options = { ...runnerOptions(), emitWat: true } as Test262CompileOptions;
    const { wat = "" } = await compile(
      `let nTop = 1; nTop = nTop * 2; nTop++; let bTop = false; bTop = nTop > 2;
const cTop = 4; let thrown = 0; try { cTop = "x"; } catch (e) { thrown = 1; }
function f(n) { let nLoc = 0, bLoc = false; for (let i = 0; i < 3; i++) { nLoc = nLoc + i; bLoc = nLoc > 1; } return bLoc ? nLoc : 0; }
if (f(1) !== 3 || !bTop || cTop + thrown !== 5) throw 1;`,
      options,
    );
    const slots = [...wat.matchAll(/\(local \$\$slot_([nb]Loc) (\w+)\)/g)].map(([, name, type]) => `${name}:${type}`);
    expect(slots).toEqual(["nLoc:f64", "bLoc:i32"]);
    expect(wat).toMatch(/\(global \$\S*nTop\S* \(mut f64\)/);
    expect(wat).toMatch(/\(global \$\S*bTop\S* \(mut i32\)/);
    expect(wat).toMatch(/\(global \$\S*cTop\S* \(mut f64\)/);
  },
  SLOW,
);
