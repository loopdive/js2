// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10817: a function has a version for a declared function that a call passes by its name, also where it hands that on to
 * another function or asks first whether it got one.
 */
import { describe, expect, it } from "vitest";
import { compiled, engineAnswerOf, run } from "./helpers/sealed-programs.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const HELPERS = `
class Known {} new Known();
function some(list, f) { if (list !== undefined) { if (f !== undefined) { for (let k = 0; k < list.length; k++) if (f(list[k], k)) return true; } else return list.length > 0; } return false; }
function search(list, value, key, compare, offset) { return searchKey(list, key(value), key, compare, offset); }
function searchKey(list, wanted, key, compare, offset) {
  if (!some(list)) return -1;
  let low = offset ?? 0, high = list.length - 1;
  while (low <= high) {
    const middle = low + ((high - low) >> 1);
    const c = compare(key(list[middle], middle), wanted);
    if (c < 0) low = middle + 1; else if (c > 0) high = middle - 1; else return middle;
  }
  return ~low;
}
function sum(list, f) { let s = 0; for (let k = 0; k < list.length; k++) s += f ? f(list[k], k) : list[k]; return s; }
function asks(list, f) { let s = typeof f === "function" ? "f" : "-"; for (let k = 0; k < list.length; k++) if (f) s += f(list[k]); return s; }
function down(list, f, n) { let s = sum(list, f); return n > 0 ? s + down(list, f, n - 1) : s; }
function pair(list, f, g) { let s = 0; for (let k = 0; k < list.length; k++) s += f(list[k]) * g(list[k]); return s; }
function beside(list, f) { const by = list.length; return pair(list, (x) => x * by, f) + pair(list, f, isOdd); }
function idOf(x) { return x.id; }
function compare(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function isOdd(x) { return x % 2 === 1; }
function changed(x) { return x; }
function needsTwo(x, y, z) { return z === undefined ? x + y : 0; }
function readsThis(x) { "use strict"; return this === undefined ? x : -x; }
function countsThem(x) { return arguments.length * x; }
function fails(x) { if (x > 2) throw new Error("at " + x); return x; }
const L = [1, 2, 3, 7], O = L.map((id) => ({ id }));`;

const PASSED: readonly (readonly [name: string, body: string])[] = [
  ["asks first", "return [some(L, isOdd), some(L), some(undefined, isOdd), some([2, 4], isOdd)].join();"],
  ["handed on", "return [search(O, { id: 3 }, idOf, compare), search(O, { id: 5 }, idOf, compare, 1)].join();"],
  [
    "literals handed on",
    "let n = 0; return search(O, { id: 7 }, (x) => { n++; return x.id; }, (a, b) => a - b) + ':' + n;",
  ],
  ["handed on beside others", "const by = 2; return beside(L, (x) => x + by) + ':' + beside(L, isOdd);"],
  ["a name and a literal", "const by = L.length; return search(O, { id: 2 }, idOf, (a, b) => (a - b) * by);"],
  [
    "a variable that changes",
    "const first = sum(L, changed); changed = (x) => x * 2; return first + ':' + sum(L, changed);",
  ],
  ["fewer arguments than parameters", "return sum(L, needsTwo);"],
  ["how it is called", "return sum(L, readsThis) + ':' + sum(L, countsThem);"],
  ["an exception", "try { return sum(L, fails); } catch (e) { return e.message; }"],
  ["no function", "return [sum(L), asks(L), asks(L, isOdd), asks(L, null)].join();"],
  ["a function that calls itself", "return down(L, isOdd, 2);"],
  [
    "local declarations",
    "let n = 0; const by = L.length; function times(x) { n++; return x * by; } function plain(x) { return x + 1; } return [sum(L, times), sum(L, plain), some(L, plain), search(O, { id: 3 }, idOf, compare), n].join();",
  ],
  [
    "local declarations of two calls",
    "function make(by) { function times(x) { return x * by; } return (l) => sum(l, times); } const a = make(2), b = make(3); return a(L) + ':' + b(L) + ':' + a(L);",
  ],
  [
    "a local declaration that changes",
    "function times(x) { return x * 2; } const first = sum(L, times); times = (x) => x * 3; return first + ':' + sum(L, times);",
  ],
];

const PROGRAM = `${HELPERS}
${PASSED.map(([, body], i) => `function case${i}() { ${body} }`).join("\n")}
function test() { return [${PASSED.map((_, i) => `case${i}()`).join(", ")}].join("\\n"); }`;

describe("#10817 versions for functions passed by name", { timeout: 240_000 }, () => {
  it.each([
    ["standalone", ""],
    ["linear", ""],
    ["standalone", "Promise.resolve(1).then(idOf);"],
  ])("answers what the JS engine does (%s) %s", async (target, before) => {
    const given = (await run(`${PROGRAM}\n${before}`, "real", { target })).answer.split("\n");
    const expected = engineAnswerOf(PROGRAM).split("\n");
    expect(PASSED.flatMap(([name], i) => (given[i] === expected[i] ? [] : [[name, given[i], expected[i]]]))).toEqual(
      [],
    );
  });

  /** The versions of functions that a program has whose `test` is `body`. */
  const versionsIn = async (body: string): Promise<string[]> => {
    const { wat } = await compiled(`${HELPERS}\nfunction test() { ${body} }`, "real", { emitWat: true });
    return watFunctionNames(wat)
      .filter((name) => name.endsWith("$caller"))
      .map((name) => name.replace(/__.*/, ""));
  };

  it("has one version for all calls with the same function", async () => {
    expect(await versionsIn("return sum(L, isOdd) + sum([5], isOdd) + sum(L, idOf);")).toEqual(["sum", "sum"]);
  });

  it("has one in a program with promises, whose errors run the last jobs (#10861)", async () => {
    expect(await versionsIn("Promise.resolve(1).then(idOf); return sum(L, isOdd);")).toContain("sum");
  });

  it("has a version of the function that it is handed on to", async () => {
    expect(await versionsIn("return search(O, O[1], idOf, compare) + search(O, O[2], idOf, compare);")).toContain(
      "searchKey",
    );
  });

  it("has versions for what a version passes itself", async () => {
    const nested = "let n = 0; sum(L, (x) => { sum(L, (y) => { n += x * y; return 0; }); return 0; }); return n;";
    expect(await versionsIn(nested)).toEqual(["sum", "sum"]);
  });

  it("has none for a variable with two functions", async () => {
    expect(await versionsIn("if (L.length > 3) changed = (x) => x * 2; return sum(L, changed);")).toEqual([]);
  });
});
