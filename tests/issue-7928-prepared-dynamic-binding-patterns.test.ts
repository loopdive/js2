// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7928 — on the Prepared path a binding pattern over a dynamic value (§8.6.2, §14.3.3) reads each element by an
// ordinary [[Get]], at any depth, with element defaults and computed keys; an array pattern reads a realm array's
// indices. Parameters bind left to right, a pattern's defaults after the defaults before it. Each compile takes
// seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it(
  "object and array patterns over dynamic values, nested, with defaults and computed keys",
  async () =>
    agreesWithNode(`var log = "";
function tick(v) { log += v; return v; }
function decl() {
  var { a, b: { c = tick("c") } = {}, ["d" + 1]: d1 = 4 } = { a: 1, d1: undefined };
  let [x, , [y = tick("y")] = [], z = x] = [5, 6];
  return a + ":" + c + ":" + d1 + ":" + x + ":" + y + ":" + z;
}
var out = decl() + "|" + log;`),
  SLOW,
);

it(
  "pattern parameters bind left to right with the defaults, in declarations, closures and arrows",
  async () =>
    agreesWithNode(`var log = "";
function tick(v) { log += v; return v; }
function f(a = tick("a"), { b = tick("b") + a } = {}, [c = tick("c")] = [], d = tick("d")) { return a + b + c + d; }
var g = function ({ p, q = p }) { return p + q; };
var h = ([m, n = m]) => m * n;
var out = f() + "|" + f(1, { b: 2 }, [3], 4) + "|" + g({ p: 2 }) + "|" + h([3]) + "|" + log;`),
  SLOW,
);

it(
  "an array pattern steps the array iterator: it reads the length each step and stays done past it",
  async () =>
    agreesWithNode(`function proto() { Array.prototype[1] = "p"; var [a, b] = [1]; delete Array.prototype[1]; return a + "," + b; }
function grow() { var arr = []; var [a = (arr.push(1, 2), 0), b] = arr; return a + "," + b; }
function holes() { var [a, , b, c] = [1, 2, 3]; return a + "," + b + "," + c; }
var out = proto() + "|" + grow() + "|" + holes();`),
  SLOW,
);

it(
  "null and undefined sources throw a TypeError",
  async () =>
    agreesWithNode(`var out = "";
function obj(v) { try { var { a } = v; return "ok"; } catch (e) { return e.constructor.name; } }
function arr(v) { try { var [a] = v; return "ok"; } catch (e) { return e.constructor.name; } }
out = obj(null) + obj(undefined) + obj(1) + arr(null) + arr(undefined) + arr([1]);`),
  SLOW,
);

it(
  "a rest element and a pattern default reading a later parameter are refused by name",
  async () => {
    expect(await refusal(`function f(o) { var { ...r } = o; return r; } var out = f({});`)).toContain(
      "ir/from-ast: object rest element in a dynamic destructuring pattern (f)",
    );
    expect(await refusal(`function g({ a = b }, b) { return a; } var out = g({});`)).toContain(
      "ir/from-ast: a parameter reads a binding in its TDZ (g)",
    );
  },
  SLOW,
);

it(
  "catch object bindings shadow outer names, initialize in order and propagate abrupt reads through finally",
  async () =>
    agreesWithNode(
      `
var f = 17, out = "";
try { throw { f: 4, nested: {} }; }
catch ({ f, next = f + 2, nested: { value = next } }) { f++; out += f + ":" + value; }
out += ":" + f;
var cause = { get x() { out += "x"; throw 4; }, get y() { out += "y"; } };
try {
  try { throw cause; } catch ({ x, y }) { out += "handler"; } finally { out += "!"; }
} catch (e) { out += e; }
try { try { throw null; } catch ({}) { out += "handler"; } } catch (e) { out += e.name; }`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "refuses TDZ reads and iterates caught values including nested strings",
  async () => {
    for (const pattern of ["x = typeof x", "x = y, y = 4"]) {
      expect(await refusal(`var x = 1, y = 2; try { throw {}; } catch ({ ${pattern} }) {}`, runnerOptions())).toContain(
        "reads a binding in its TDZ",
      );
    }
    await agreesWithNode(
      `
var out = "";
try { throw { v: "🙃b" }; } catch ({ v: [a, b] }) { out += a + ":" + b; }
try { throw [1, 2]; } catch ([x, y]) { out += ":" + x + ":" + y; }
try { try { throw {}; } catch ([z]) { out += "bad"; } } catch (e) { out += ":" + e.name; }
`,
      true,
      runnerOptions(),
    );
  },
  SLOW,
);
