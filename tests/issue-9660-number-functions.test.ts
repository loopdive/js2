// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9660: a loop that reads arrays keeps their elements as Numbers where it calls functions that only calculate. Each
// program below gives its loops arrays of every kind and is checked against node.
import { describe, expect, it } from "vitest";
import { agreesOnEveryArray, agreesOnEveryTypedArray, loopsOf } from "./helpers/array-loop-programs.js";

const SLOW = 300_000;

/** A sum of what `call` answers for the elements of every array. */
const sum = (call: string): string =>
  `each(function (a, k) { var s = 0; for (var i = 0; i < a.length && i < 9; i++) s += ${call}; return s; });`;

/** What a function is written in that only calculates, with a call of it. */
const CALCULATES: Readonly<Record<string, readonly [string, string]>> = {
  "a choice": ["function calc(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }", "calc(a[i], 2, 4)"],
  "its parameter": ["function calc(x) { return x; }", "calc(a[i])"],
  "a loop of its own": [
    "function calc(x) { let n = 0; while (x > 1 && n < 50) { x /= 2; n++; } return n; }",
    "calc(a[i]) + a[i]",
  ],
  "variables, jumps and Booleans": [
    `function calc(x, y) { var big = x > y, r = 1; for (let j = 0, m = 3; j < m; ++j) { if (!big) { r = r * 2 | 1; continue; }
      if (j === 2) break; const h = (r += j, r - x); r = h || y; } if (big) return r; else { return -r; } }`,
    "calc(a[i], i)",
  ],
  "a call of itself": ["function calc(x) { return x > 1 && x < 30 ? calc(x - 1) + 1 : +x; }", "calc(a[i])"],
  "calls of each other": [
    "function even(x) { return x > 0 && x < 30 ? odd(x - 1) : x; } function odd(x) { return x > 0 ? even(x - 1) : -x; }",
    "even(a[i])",
  ],
  "Math and a constant": [
    "const LIMIT = 2; function calc(x) { return Math.max(Math.abs(x), LIMIT) % 5; }",
    "calc(a[i]) * calc(i)",
  ],
};

/** `calc` calls a function that `replace` replaces through the global object. */
const replaced = (replace: string): readonly [string, string] => [
  `var calls = 0; function calc(x) { return other(x); } function other(x) { return x + 1; }
    ${replace.replace("NEW", 'function (x) { calls++; return "g" + x; }')}`,
  "calc(a[i])",
];

/** Functions that do more, or may answer something else, with a call and what else to show. */
const DOES_MORE: Readonly<Record<string, readonly [string, string]>> = {
  "calls a function replaced as a property of globalThis": replaced("globalThis.other = NEW;"),
  "calls a function replaced as a property of this": replaced("this.other = NEW;"),
  "calls a function that a descriptor replaced": replaced('Object.defineProperty(this, "other", { value: NEW });'),
  "counts its calls": ["var calls = 0; function calc(x) { calls++; return x; }", "calc(a[i])"],
  "answers undefined at times": ["function calc(x) { if (x > 1) return x; }", "calc(a[i])"],
  "calls a method of Math that the program replaced": [
    `var calls = 0, own = Math; own.abs = function (x) { calls++; return x > 1 ? NaN : "7"; };
    function calc(x) { return Math.abs(x); }`,
    "calc(a[i])",
  ],
  "is called with fewer values": ["function calc(x, y) { return y; }", "calc(a[i])"],
  "reads a variable before it is stored": [
    "function calc(x) { for (var j = 0; j < 2; j++) { if (j) return y; if (x > 9) var y = 1; } return x; }",
    "calc(a[i])",
  ],
  throws: ['function calc(x) { if (x === 3) throw new RangeError("three"); return x; }', "calc(a[i])"],
  "reads what the loop holds": ["var held = [1, 2, 3]; function calc(x) { return held.length + x; }", "calc(a[i])"],
};

/** The program with `code`, and the number of calls its functions counted. */
const program = ([code, call]: readonly [string, string]): string =>
  `${code}\n${sum(call)}${code.includes("calls") ? "\nput(calls);" : ""}`;

describe("#9660 loops on Numbers that call functions which only calculate", () => {
  it.each(Object.entries({ ...CALCULATES, ...DOES_MORE }))(
    "%s",
    async (_, each) => {
      await agreesOnEveryArray(program(each));
    },
    SLOW,
  );

  it(
    "a function that answers a Boolean",
    async () => {
      await agreesOnEveryArray(program(["function f(x) { return x > 1; }", "f(a[i])"]));
    },
    SLOW,
  );

  it(
    "a function that is replaced on the way",
    async () => {
      await agreesOnEveryArray(`function f(x) { return g(x); } function g(x) { return x + 1; }
${sum("f(a[i])")}
g = function (x) { asked++; return "g" + x; };
${sum("f(a[i])")}`);
    },
    SLOW,
  );

  it(
    "in loops that write typed arrays",
    async () => {
      await agreesOnEveryTypedArray(`function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
function late(x) { return x > 1 ? x + LATE : x; }
each(function (a, k) { a = a && a.slice ? a.slice() : a; for (var i = 0; i < 4; i++) a[i] = clamp(i * k, 1, 200); return String(a); });
each(function (a) { a = a && a.slice ? a.slice() : a; for (var i = 0; i < 4; i++) a[i] = clamp(a[i + 1], 1, 200) + 1; return String(a); });
each(function (a) { a = a && a.slice ? a.slice() : a; try { put(shift(a)); } catch (e) { put(e.name); } return String(a); });
function shift(a) { for (var i = 0; i < 4; i++) a[i] = late(i); return i; }
const LATE = 5;`);
    },
    SLOW,
  );

  const loops = ([code, call]: readonly [string, string]): Promise<number> =>
    loopsOf(`for (var i = 0; i < a.length; i++) s = s * 2 + ${call.replaceAll("k", "3")};`, code);

  it.each(Object.entries(CALCULATES))(
    "%s: the loop has a copy on Numbers",
    async (_, each) => {
      expect(await loops(each)).toBeGreaterThanOrEqual(2);
    },
    SLOW,
  );

  it.each(Object.entries(DOES_MORE))(
    "%s: the loop has none",
    async (_, each) => {
      expect(await loops(each)).toBe(1);
    },
    SLOW,
  );
});
