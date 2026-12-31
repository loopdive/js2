// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10734 — in a program with BigInts, `x++` and `x--` convert their operand once and leave a boxed Number boxed. Every
// row takes values of all kinds, at and beyond the edges of the small integers, and is checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const VALUES = `var out = "", calls = 0;
function show(v) { return Object.is(v, -0) ? "-0" : typeof v + " " + String(v); }
function counting(value) { return { valueOf: function () { calls++; return value; } }; }
var values = [0, -0, 1, -1, 1.5, NaN, Infinity, 1073741823, -1073741824, 2147483647, 9007199254740991, 1e300, "3", "x",
  "", null, undefined, true, [], [4], 5n, -1n, 0n, counting(7), counting("8"), counting(9n), Object(2n), Object(3),
  Symbol("s"), { valueOf: function () { throw new RangeError("no number"); } }];
function each(name, f) {
  out += "\\n" + name + ":";
  values.forEach(function (value) {
    calls = 0;
    try { out += f(value).map(show).join() + " " + calls + ";"; } catch (e) { out += e.name + " " + calls + ";"; }
  });
}
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "a variable whose old value is used or not",
    `each("statement", function (x) { x++; return [x]; });
each("statement down", function (x) { x--; return [x]; });
each("prefix", function (x) { var y = ++x; return [x, y]; });
each("prefix down", function (x) { var y = --x; return [x, y]; });
each("postfix", function (x) { var y = x++; return [x, y]; });
each("postfix down", function (x) { var y = x--; return [x, y]; });
each("in parentheses", function (x) { (x)++; var y = ((x)--); return [x, y]; });
each("in a sequence", function (x) { for (var i = 0; i < 2; i++, x++); return [x, (x++, x)]; });
each("as the step of a loop", function (x) { var n = 0; for (; n < 3; x++) n++; return [x, n]; });
each("twice in one expression", function (x) { return [x++ - x++, x]; });`,
  ],
  [
    "a captured variable, a field and an element",
    `each("captured", function (x) { function step() { x++; return x--; } var y = step(); return [y, x]; });
each("field", function (x) { var o = { x: x }; o.x++; var y = o.x--; return [y, --o.x, o.x]; });
each("element", function (x) { var a = [x, x], i = 0; a[i++]++; var y = a[i]--; return [y, a[0], a[1], i]; });
each("accessor", function (x) {
  var log = 0, o = { get x() { log++; return x; }, set x(v) { log += 10; x = v; } };
  o.x++; ++o.x; return [o.x--, x, log];
});`,
  ],
];

describe("#10734 updates of a value of any type", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => agreesWithNode(VALUES + source, false, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "a small integer is stepped as one, and the old value is not boxed again",
    async () => {
      const source = `var out = "" + 5n, list = [1, "3"];
[function (x) { x++; return x; }, function (x) { return [x++, x]; }].forEach(function (f, i) { out += f(list[i]); });`;
      const { errors, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
      const updates = watFunctionNames(wat!).filter((name) => name.includes("__closure_"));
      for (const body of updates.slice(0, 2).map((name) => watFunction(wat!, name))) {
        expect(body).toMatch(/i31\.get_s\s+i32\.const -1\s+i32\.sub/);
        expect(body).not.toContain("f64.mul");
      }
    },
    SLOW,
  );
});
