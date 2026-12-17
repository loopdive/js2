// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7953 — on the Prepared path a binding pattern over a dynamic value (#7928) binds in every declaration position:
// a top-level `var`/`let`/`const` (its leaves are script globals) and a for-of head (the catch parameter is #7965's).
// An array pattern's rest element collects the remaining iterator steps into a new array. Each compile takes seconds,
// so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortBodies,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it(
  "a top-level pattern binds script globals: var leaves are hoisted and repeatable, let leaves have a TDZ",
  async () =>
    agreesWithNode(
      `var s = typeof d + d;
function early() { return late; }
try { early(); } catch (e) { s += e.constructor.name; }
var o = { a: 1, b: [2, 3] };
var a = 0;
var { a, b: [c, d = 9] } = o;
var [d, ...e] = [4, 5, 6];
let [late, { k: other = 7 }] = [8, {}];
const { cc } = { cc: 5 };
function read() { return a + ":" + c + ":" + d + ":" + e.join("") + ":" + late + other + cc; }
var out = s + "|" + read() + "|" + early();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "an array rest element collects the remaining steps, nested and after elisions, as own data properties",
  async () =>
    agreesWithNode(
      `var log = "";
function f() {
  var [a, ...r] = [1, 2, 3];
  var [x, y, ...none] = [1];
  let [, ...[p, q = 7, ...deep]] = [0, 1, undefined, 3, 4];
  return a + "|" + r.length + r[0] + r[1] + "|" + none.length + Array.isArray(none) + "|" + p + q + deep.join("-");
}
function setter() {
  Object.defineProperty(Array.prototype, "0", { set: function () { log += "S"; }, get: function () { return "G"; }, configurable: true });
  var [...r] = [1, 2];
  delete Array.prototype[0];
  return r.join();
}
var out = f() + "|" + setter() + "|" + log;`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  SLOW,
);

it(
  "a for-of head takes a pattern; a per-iteration leaf is captured per iteration",
  async () =>
    agreesWithNode(`function loop() {
  var s = "";
  for (const [a, b = 9] of [[1, 2], [3]]) s += a + ":" + b + ";";
  for (let { x, y: [z, ...rest] } of [{ x: 1, y: [2, 3] }]) s += x + z + rest.length;
  var fs = [];
  for (const [k] of [[1], [2]]) fs.push(function () { return k; });
  return s + fs[0]() + fs[1]();
}
var n = 0;
function tail() { for (const { a } of [{ a: 1 }, { a: 2 }]) n += a; }
function head() { for (let { a } of [null]) n++; }
function kind(f) { try { f(); return "ok"; } catch (e) { return e.constructor.name; } }
tail();
var out = loop() + "|" + n + "|" + kind(head);`),
  SLOW,
);

it(
  "a pattern over a null or undefined literal throws the realm's TypeError, also as a function's last statement",
  async () =>
    agreesWithNode(`function obj() { var { a } = null; return 1; }
function arr() { var [a] = undefined; return 1; }
function last() { let { a } = null; }
function kind(f) { try { f(); return "ok"; } catch (e) { return e.constructor.name + (e instanceof TypeError); } }
var out = kind(obj) + kind(arr) + kind(last);`),
  SLOW,
);

it(
  "a function's last statement: a let/const declaration runs, a resource declaration stays refused",
  async () => {
    await agreesWithNode(
      `var n = 0;
function plain() { let [a] = [n += 1]; }
var expression = function () { const { k } = { k: (n += 10) }; };
var arrow = () => { let x = (n += 100); };
plain(); expression(); arrow();
var out = String(n);`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
    expect(await abortBodies("function g(){using x=1;} g();", runnerOptions())).toEqual([
      "g: ir/from-ast: unsupported tail statement FirstStatement in g",
    ]);
  },
  SLOW,
);

it(
  "review cases: evaluation order, computed keys, a top-level for-of pattern, labelled exits",
  async () =>
    agreesWithNode(
      `var log = "";
var src = { get a() { log += "a"; return 1; }, get b() { log += "b"; return undefined; } };
var { b = (log += "d", 2), a } = src;
var k = "x";
var { [k]: v, [k + "y"]: w = 2 } = { x: 1 };
var s = "";
for (const { p, q: [c] } of [{ p: 1, q: [2] }, { p: 3, q: [4] }]) s += p + c;
function labelled(l) {
  var r = "";
  outer: for (const [x, y] of l) {
    if (x === 2) continue;
    for (const { c } of y) { if (c > 5) break outer; r += x + ":" + c + ";"; }
  }
  return r;
}
var out = log + a + b + "|" + v + w + "|" + s + "|" + labelled([[1, [{ c: 1 }]], [2, []], [3, [{ c: 2 }, { c: 9 }]], [4, []]]);`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "an object rest element, a var for-of head, a write to a const leaf and a leaf sharing a function's name are refused by name",
  async () => {
    expect(await refusal(`function f(o) { var { a, ...r } = o; return a; } var out = f({ a: 1 });`)).toContain(
      "object rest element in a dynamic destructuring pattern",
    );
    expect(await refusal(`function f(o) { for (var [a] of o) return a; } var out = f([[1]]);`)).toContain(
      "for-of over a dynamic value with a var head",
    );
    expect(await refusal(`const [c] = [1]; c = 2; var out = c;`, runnerOptions())).toContain("const-write");
    expect(await refusal(`var [f] = [1]; function f() {} var out = typeof f;`, runnerOptions())).toContain(
      "shares its binding with a function declaration",
    );
  },
  SLOW,
);
