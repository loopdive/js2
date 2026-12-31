// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9106 — `<`, `<=`, `>` and `>=` of two untyped values compare two Numbers in place and leave every other pair to one
// shared function per operator. The answers are checked against node, the sharing is read from the emitted module.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const NAMES = ["__compare_lt", "__compare_le", "__compare_gt", "__compare_ge"];

/** `out` gets every operator's answer, or what it throws, for every two of `values`. */
const matrix = (values: string) => `function all(a, b) { return [a < b, a <= b, a > b, a >= b].map(Number).join(""); }
var out = "";
for (var a of [${values}]) for (var b of [${values}]) { try { out += all(a, b) + ";"; } catch (e) { out += e + ";"; } }`;

const PROGRAMS: readonly [string, string][] = [
  [
    "primitives",
    matrix(`0, -0, 1, 1.5, NaN, Infinity, -Infinity, 1073741824, 4294967296, "", "0", "1", "10", "9", " 1 ", "x", "NaN",
      true, false, null, undefined`),
  ],
  [
    "objects, functions, arrays and wrappers beside primitives",
    `function f() { return 1; }
${matrix(`{}, { valueOf: function () { return 1; } }, { toString: function () { return "x"; } }, f, [], [2], [1, 2],
      new Number(1), new String("x"), new Boolean(true), 0, 1, "1", "x", "", null, undefined, NaN`)}`,
  ],
  [
    "conversions, once each and the left side's first, also where they throw or answer an object",
    `var log = "";
function make(name, value) { return { valueOf: function () { log += name; if (value === "!") throw name; return value; } }; }
${matrix(`make("a", 1), make("b", "1"), make("c", "!"), make("d", {}), 1, "2"`)}
out += log;`,
  ],
  [
    "one side known: a number, a sum, a string, a Boolean, null",
    `function known(v, n) { var s = n - 0.5; return [v < 1, 1 >= v, s > v, v <= s, v < "1", "x" > v, v > true, v >= null].map(Number).join(""); }
var out = "";
for (var v of [0, 1, 1.5, -0, NaN, "1", "x", "", true, null, undefined, {}, [1]]) out += known(v, 1) + known(v, v) + ";";`,
  ],
  [
    "loops and variables that change their kind",
    `function largest(list) { var m; for (var i = 0; i < list.length; i++) if (i == 0 || list[i] > m) m = list[i]; return m; }
var out = [largest([3, 1, 5.5, 2]), largest(["b", "c", "a"]), largest([1, "2", 3, "x"]), largest([null, -1, true])].join();`,
  ],
];
const BIGINTS_AND_SYMBOLS = `${matrix(`1n, 2n, -1n, 9007199254740993n, 1, 1.5, NaN, "1", "x", true, null, undefined, {}`)}
try { out += Symbol("s") < 1; } catch (e) { out += e.name; }`;

describe("#9106 the order of untyped values", () => {
  it.each(PROGRAMS.flatMap(([name, source]) => (["wasmgc", "linear"] as const).map((lane) => [name, lane, source])))(
    "agrees with node: %s (%s)",
    async (_name, lane, source) => {
      const options = { ...runnerOptions(), ...laneOptions(lane as "wasmgc" | "linear") };
      await agreesWithNode(source, true, options, freshRealmOut);
    },
    SLOW,
  );

  it(
    "agrees with node: a BigInt beside anything, a Symbol",
    async () => {
      await agreesWithNode(BIGINTS_AND_SYMBOLS, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "keeps two Numbers at the site and holds one function per operator",
    async () => {
      const source = `function lt(a, b) { return a < b; }
function both(a, b) { return a < b || a >= b; }
function sums(a, b, c) { return a + b < c + a; }
var out = [sums(1, 2, "x"), lt(1, 2), lt("a", "b"), lt({}, 1), both(1, "x"), both("x", 1)].join();`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const names = watFunctionNames(result.wat!);
      expect(NAMES.map((name) => names.filter((other) => other === name).length)).toEqual([1, 0, 0, 1]);
      // A sum is no object: nothing converts.
      const sums = watCallTargets(result.wat!, watFunction(result.wat!, "sums"));
      expect(sums.filter((name) => NAMES.includes(name))).toEqual([]);
      expect(watFunction(result.wat!, "lt")).toContain("f64.lt");
      expect(
        watCallTargets(result.wat!, watFunction(result.wat!, "lt")).filter((name) => NAMES.includes(name)),
      ).toEqual([NAMES[0]]);
    },
    SLOW,
  );
});
