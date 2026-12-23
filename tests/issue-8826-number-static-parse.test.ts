// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8826 — `Number.parseInt(…)` and `Number.parseFloat(…)` off the unchanged global `Number` are the calls of the global
// functions of those names (§21.1.2.12-13) on the Prepared path. The operands are parameters, so nothing folds.
import { afterEach, describe, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 120_000;
const UNREACHABLE = (name: string) => `Number.${name} is not reachable on this path yet (#7350 B3bc)`;

describe("#8826 Number.parseInt / Number.parseFloat", () => {
  it("is the first value of the program", () => agreesWithNode(`var out = String(Number.parseInt("ff", 16));`), SLOW);

  it(
    "agrees with node over radices and operand kinds",
    () =>
      agreesWithNode(`function show(v) { return (v === 0 && 1 / v < 0 ? "-0" : String(v)) + ","; }
function pi(s, r) { return show(Number.parseInt(s, r)); }
function pf(s) { return show(Number.parseFloat(s)); }
var out = pi("0x1f") + pi("0x1f", 16) + pi("17", 8) + pi("zz", 36) + pi("1", 37) + pi("12", "8") + pi(" -12px")
  + pi("") + pi("-0") + pi(null, 36) + pi(undefined) + pi(42.9) + pi({ toString: function () { return "33"; } })
  + pf("1e3") + pf(" 3.14abc") + pf("-0") + pf("Infinity") + pf("") + pf(2.5) + pf(null)
  + show(Number.parseInt()) + show(Number.parseFloat());`),
    SLOW,
  );

  it(
    "evaluates every argument in order, then ToString, then the radix's ToNumber",
    () =>
      agreesWithNode(`var log = "";
function arg(v, tag) { log = log + tag; return v; }
function call(a, b, c) { return Number.parseInt(arg(a, "1"), arg(b, "2"), arg(c, "3")); }
var s = { toString: function () { log = log + "s"; return "11"; } };
var r = { valueOf: function () { log = log + "r"; return 2; } };
var threw = { toString: function () { throw new TypeError("t"); } };
var out = call(s, r, 0) + ":" + log;
try { call(threw, r, 0); } catch (e) { out = out + e.message; } finally { out = out + log; }`),
    SLOW,
  );

  it(
    "answers a number wherever it stands: statements, loops, closures, locals, operands",
    () =>
      agreesWithNode(`var n = 0;
function statement(o) { Number.parseInt(o, 16); Number.parseFloat(o); return n; }
function sum(list) { var total = 0; for (var i = 0; i < list.length; i++) total += Number.parseInt(list[i], 10); return total; }
function reused(o) { var v = o.k; v = Number.parseFloat(v); var w = 0; w = Number.parseInt("7"); return v + w; }
function high(s) { var h = Number.parseInt(s, 16) - 0x10000; return h !== h ? s : h < 0; }
var closed = function (base) { return function (s) { return Number.parseInt(s, base); }; }(2);
var out = statement({ toString: function () { n++; return "1"; } }) + ":" + sum(["1", "2x", 3]) + ":" + reused({ k: "1.5" })
  + ":" + high("41") + high("q") + ":" + closed("101") + ":" + Number.parseInt("255").toFixed(1)
  + ":" + (Number.parseInt("x") ? "t" : "f") + ":" + typeof Number.parseInt("1");`),
    SLOW,
  );

  it(
    "leaves a program's own Number alone",
    () =>
      agreesWithNode(`function own(s) { var Number = { parseInt: function (v) { return "mine:" + v; } }; return Number.parseInt(s); }
function param(Number, s) { return Number.parseFloat(s); }
var out = own("7") + param({ parseFloat: function (v) { return "p:" + v; } }, "8");`),
    SLOW,
  );

  it.each([
    ["a write of the member", `Number.parseInt = function () { return 5; };`],
    ["a write through an alias", `var N = Number; N.parseInt = function () { return 5; };`],
    ["a definition", `Object.defineProperty(Number, "parseInt", { value: function () { return 5; } });`],
  ])(
    "does not read past %s",
    async (_label, write) => {
      const source = `${write}\nvar out = String(Number.parseInt("ff", 16));`;
      expect(await refusal(source, runnerOptions())).toContain(UNREACHABLE("parseInt"));
    },
    SLOW,
  );

  it(
    "still refuses the member's value, an optional and a spread call by name",
    async () => {
      const bodies = await abortBodies(`function value() { return Number.parseInt; }
function optional(s) { return Number.parseFloat?.(s); }
function spread(a) { return Number.parseInt(...a); }
var out = "x";`);
      expect(bodies.map((row) => row.split(":")[0]).sort()).toEqual(["optional", "spread", "value"]);
      expect(bodies.find((row) => row.startsWith("value"))).toContain(UNREACHABLE("parseInt"));
      expect(bodies.find((row) => row.startsWith("optional"))).toContain(UNREACHABLE("parseFloat"));
    },
    SLOW,
  );
});
