// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — `Array.prototype.<m>.call(recv, …)` on arrays and array-likes, and a
// method call on its result, as test262's `compareArray.format` does it.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

/** What `run` answers, which has to be what it answers in Node. */
async function run(source: string): Promise<unknown> {
  const { js2, node } = await bothAnswers(source, "run", [], { fileName: "test.js", skipSemanticDiagnostics: true });
  expect(js2).toBe(node);
  return js2;
}

/** Each check is a boolean expression; `run()` sets bit i when check i holds. */
function program(subjects: string, checks: readonly string[]): string {
  return `${subjects}
export function run() {
  var n = 0;
  var like = { length: 3, 0: "a", 1: 2, 2: true };
  var arr = [1, 2, 3];
  function S(x) { return "" + x; }
  function add(acc, x) { return acc + x; }
  function big(x) { return x > 1; }
${checks.map((check, i) => `  if (${check}) n += ${2 ** i};`).join("\n")}
  return n;
}`;
}

const SUBJECTS = `function fmt(arrayLike, S) { return "[" + Array.prototype.map.call(arrayLike, S).join(", ") + "]"; }
function joined(a, sep) { return Array.prototype.join.call(a, sep); }
function summed(a, f, init) { return Array.prototype.reduce.call(a, f, init); }
function kept(a, f) { return Array.prototype.filter.call(a, f).join("|"); }
function anyBig(a, f) { return String(Array.prototype.some.call(a, f)); }`;

const CHECKS = [
  'fmt(like, S) === "[a, 2, true]"',
  'fmt(arr, S) === "[1, 2, 3]"',
  'fmt([], S) === "[]"',
  'fmt([1, "a", undefined], S) === "[1, a, undefined]"', // compareArray.format's own row shape
  'joined(like, "-") === "a-2-true"',
  'joined(arr, "") === "123"',
  "summed(arr, add, 10) === 16",
  "summed({ length: 2, 0: 5, 1: 6 }, add, 1) === 12",
  'kept(arr, big) === "2|3"',
  'kept(like, big) === "2"',
  'anyBig(like, big) === "true"',
  'anyBig([0, 1], big) === "false"',
];

/** `[method, extra arguments]`, called on a receiver `a` with the callback `S`; the result is returned as it is. */
const RETURNED: readonly (readonly [string, string])[] = [
  ["slice", ""],
  ["splice", ", 0, 1"],
  ["reverse", ""],
  ["sort", ""],
  ["fill", ", 1"],
  ["flat", ""],
  ["with", ", 0, 1"],
  ["copyWithin", ", 0, 1"],
  ["map", ", S"],
  ["filter", ", S"],
  ["concat", ", 1"],
  ["flatMap", ", S"],
  ["toReversed", ""],
  ["toSorted", ""],
  ["toSpliced", ", 0, 1"],
  ["forEach", ", S"],
];

const FORMAT = `function fmt(x) { return Array.prototype.map.call(x, String).join(", "); }`;

describe("#7106 — Array.prototype.<m>.call answers as in Node", () => {
  it("on arrays and array-likes", async () => {
    expect(await run(program(SUBJECTS, CHECKS))).toBe(2 ** CHECKS.length - 1);
  });

  it("when the result is returned", async () => {
    const subjects = RETURNED.map(
      ([method, extra]) => `function ret_${method}(a, S) { return Array.prototype.${method}.call(a${extra}); }`,
    ).join("\n");
    await run(
      program(
        subjects,
        RETURNED.map(([method]) => `ret_${method}(arr, big) !== undefined`),
      ),
    );
  });

  it("when an element of the result is read", async () => {
    const source = program(
      `function first(a) { return Array.prototype.slice.call(a)[0]; }
       function last(a) { return Array.prototype.toReversed.call(a)[0]; }`,
      ["first(like) === 'a'", "first(arr) === 1", "last(arr) === 3", "last(like) === true"],
    );
    expect(await run(source)).toBe(2 ** 4 - 1);
  });

  it.each([
    ["an array", "[1, 2]", "1, 2"],
    ["an empty array", "[]", ""],
    ["an array with a gap", "[1, , 3]", "1, , 3"],
    ["a typed array", "new Int8Array([4, 5])", "4, 5"],
    ["an array-like", '{ length: 2, 0: "a", 1: "b" }', "a, b"],
  ])("when all its callers give it %s", async (_, receiver, text) => {
    expect(await run(`${FORMAT}\nexport function run() { return fmt(${receiver}); }`)).toBe(text);
  });

  it("when `Array` is a parameter", async () => {
    const source = program(`function shadowed(Array, a) { return Array.prototype.join.call(a, "-"); }`, [
      'shadowed({ prototype: { join: function (x) { return "own:" + x.length; } } }, like) === "own:undefined"',
    ]);
    await run(source);
  });
});
