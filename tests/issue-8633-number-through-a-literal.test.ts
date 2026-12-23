// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8633) A number that goes through an object literal and back into its own slot stays a number. In TypeScript the
// annotated result shows it: a dynamic value in the slot aborts the function.
import { afterEach, expect, it, vi } from "vitest";
import { ts } from "../src/ts-api.js";
import type { Test262CompileOptions } from "./helpers/test262-compiler.js";
import {
  agreesWithNode,
  nodeOut,
  preparedOptions,
  runnerOptions,
  slotTypes,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

afterEach(() => vi.unstubAllEnvs());

const TYPED = `function count(n: number): number {
  let x = 0; for (let i = 0; i < n; i++) { const v = { x: x + 1 }; x = v.x; } return x; }
function fib(n: number): number {
  let a = 0, b = 1; for (let i = 0; i < n; i++) { const p = { a: b, b: a + b }; a = p.a; b = p.b; } return a; }
function crossed(n: number): number {
  let a = 0, b = 0; for (let i = 0; i < n; i++) { const o = { x: b + 1 }, q = { y: a }; a = o.x; b = q.y; } return a + b; }
function getter(n: number): number {
  let a = 0; for (let i = 0; i < n; i++) { const o = { get x() { return a + 1; } }; a = o.x; } return a; }
function nested(n: number) {
  let x = 1; const v = { x: n > 0 ? nested(n - 1) + 1 : 1 }; x = v.x; return x; }
var out = [count(5), fib(7), crossed(3), getter(3), nested(4)].join();`;

const typescript = { ...preparedOptions(), fileName: "entry.ts", allowJs: false } as Test262CompileOptions;

it(
  "keeps the locals of a cycle through a literal typed",
  async () => {
    await agreesWithNode(TYPED, true, typescript, (body) => nodeOut(ts.transpile(body)));
    const locals = ["count.x", "fib.a", "fib.b", "crossed.a", "crossed.b", "nested.x"];
    expect(await slotTypes(TYPED, locals, typescript)).toEqual(locals.map((local) => `${local}:f64`));
  },
  SLOW,
);

// Each compound assignment but `+=` answers a Number whatever its right side is, so the local stays one.
const COMPOUND = `var log = "";
function id(v: any): any { return v; }
function scaled(v: any): number { let a = 3; const o = { x: a }; a = o.x; a *= v; return a; }
function reduced(v: any): number { let a = 3; const o = { x: a }; a = o.x; a -= id(v); return a; }
function plain(v: any): number { let b = 7; b *= v; b -= [v][0]; return b; }
function each(v: any) { let c = 9, r = ""; const o = { x: c };
  c = o.x; c /= v; r += c + ","; c = o.x; c %= v; r += c + ","; c = o.x; c **= v; r += c + ",";
  c = o.x; c <<= v; r += c + ","; c = o.x; c >>= v; r += c + ","; c = o.x; c &= v; r += c + ",";
  c = o.x; c >>>= v; r += c + ","; c = o.x; c |= v; r += c + ","; c = o.x; c ^= v; r += c + ",";
  return r; }
function loop(k: any): number { let s = 0; for (let i = 0; i < 4; i++) { const p = { s: s, i: i }; s = p.s + p.i; s *= k; } return s; }
function thrown(v: any): number { let d = 3; try { d *= v; } catch (e) { d -= 1; } return d; }
function all(v: any) { return scaled(v) + " " + reduced(v) + " " + plain(v) + " " + each(v) + " " + loop(v); }
var three: any = [3][0], top = 4, held = { x: top }; top = held.x; top -= three;
var object: any = { valueOf: function () { log += "v"; return 5; } };
var out = [all(2), all("4"), all(true), all(null), all(undefined), all("x"), all(object), thrown(Symbol()), top, log].join(";");`;

it(
  "keeps a local a number beside the dynamic right side of a compound assignment",
  async () => {
    await agreesWithNode(COMPOUND, true, typescript, (body) => nodeOut(ts.transpile(body)));
    const locals = ["scaled.a", "reduced.a", "plain.b", "each.c", "loop.s", "thrown.d"];
    expect(await slotTypes(COMPOUND, locals, typescript)).toEqual(locals.map((local) => `${local}:f64`));
  },
  SLOW,
);

it(
  "widens every local of the cycle that some store gives another value",
  async () =>
    agreesWithNode(
      `function kind(v) { return typeof v + v; }
function id(v) { return v; }
function late(v) { let a = 0, b = 0, c = 0;
  for (let i = 0; i < 4; i++) { const o = { x: b }, q = { y: c }; a = o.x; b = q.y; c = v; } return kind(a) + kind(b); }
function written(v) { let x = 0;
  for (let i = 0; i < 3; i++) { const o = { x: x + 1 }; if (i === 2) o.x = v; x = o.x; } return kind(x); }
function called(v) { let x = 0;
  for (let i = 0; i < 3; i++) { const o = { x: id(x) }; x = o.x; x = id(v); } return kind(x); }
function initial(v) { let x = 0;
  for (let i = 0; i < 3; i++) { const o = { x: x }; let y = o.x; x = y; if (i) y = v; if (i === 2) x = y; } return kind(x); }
function unset() { let x = 0, u; for (let i = 0; i < 3; i++) { const o = { x: i === 2 ? u : x }; x = o.x; } return kind(x); }
function concat(v) { let x = 0; for (let i = 0; i < 3; i++) { const o = { x: x + v }; x = o.x; } return kind(x); }
function nested(n, v) { let x = 1; const o = { x: n > 0 ? nested(n - 1, v) : v }; x = o.x; return x; }
var out = [late("s"), late(1), written("s"), written(1), called("s"), called(1), initial("s"), initial(1), unset(),
  concat("s"), concat(1), kind(nested(3, "s")), kind(nested(3, 1))].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);
