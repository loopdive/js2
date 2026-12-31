// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10054 — two small integers are added, subtracted and compared as integers, also where the program's types are proven,
// and a Number becomes a value without a saturating conversion. Every row takes values at and beyond the edges of the
// small integers and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const NUMBERS = `[0, -0, 1, -1, 1.5, -0.5, NaN, Infinity, -Infinity, 5e-324, 1073741823, 1073741824, -1073741824,
  -1073741825, 2147483647, 2147483648, -2147483648, -2147483649, 4294967295, 4294967296, 4503599627370496.5,
  6755399441055744, 9007199254740991, -9007199254740992, 1e300]`;

const SHOW = `var out = "";
function show(v) { return Object.is(v, -0) ? "-0" : typeof v === "string" ? JSON.stringify(v) : String(v); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "two values of any type meet",
    `var calls = 0, counting = { valueOf: function () { return ++calls; } };
var values = ${NUMBERS}.concat(["3", "x", null, undefined, true, [], [4], counting, 5n]);
[function (a, b) { return a + b; }, function (a, b) { return a - b; }, function (a, b) { return a < b; },
  function (a, b) { return a <= b; }, function (a, b) { return a > b; }, function (a, b) { return a >= b; },
  function (a, b) { return a === b; }, function (a, b) { return a !== b; }, function (a, b) { return a == b; },
  function (a, b) { return a - b < b ? "less" : "not less"; }, function (a, b) { a -= b; b = a - b; return a + b; },
].forEach(function (f, n) {
  out += "\\n" + n + ":";
  values.forEach(function (a) { values.forEach(function (b) {
    try { out += show(f(a, b)) + ";"; } catch (e) { out += e.name + ";"; }
  }); });
});`,
  ],
  [
    "the program holds numbers alone, and holes",
    `var values = ${NUMBERS}, holes = [1, , 3], kept = [];
var next = function (x) { return x + 1; }, less = function (x) { return x - 1; }, small = function (x) { return x < 2; };
values.map(next).concat(values.map(less), values.filter(small), holes.map(next)).forEach(function (v) { out += show(v) + ";"; });
for (var i = 0; i < 5; i++) kept.push(next(holes[i]), less(holes[i]), small(holes[i]));
kept.forEach(function (v) { out += show(v) + ";"; });
out += values.reduce(function (sum, x) { return sum + x; }, 0) + ";" + [1073741823, 1, 7].reduce(function (sum, x) { return sum + x; });`,
  ],
  [
    "each value is read before the second one changes it",
    `var log = "";
function trace(name, value) { return { valueOf: function () { log += name; return value; } }; }
function swap(a, b) { var c = a - (b = 7, b); return [a - b, c, a < b]; }
[[1, 2], [trace("p", 5), 3], [4, trace("q", 6)], [trace("r", 1), trace("s", 2)]].forEach(function (pair) {
  var a = pair[0], b = pair[1];
  out += [a - b, a + b, a < b, a >= b, swap(a, b)].join() + log + ";"; log = "";
});`,
  ],
];

describe("#10054 two small integers stay integers", () => {
  it.each(ROWS)("%s", async (_, source) => agreesWithNode(SHOW + source, false, runnerOptions(), freshRealmOut), SLOW);

  it(
    "the difference of two unknown values has a way for small integers",
    async () => {
      const source = `var out = "", minus = function (a, b) { return a - b; }, list = [1, "3"];
[minus, Math.max].forEach(function (f, i) { out += f(list[i], list[0]); });`;
      const { errors, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
      const minus = watFunctionNames(wat!).find((name) => name.includes("__closure_"))!;
      expect(watFunction(wat!, minus)).toMatch(/i31\.get_s\s+i32\.sub/);
    },
    SLOW,
  );
});
