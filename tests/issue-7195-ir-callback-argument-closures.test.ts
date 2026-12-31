// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7195 — a function given to a function that another function keeps as a
// property, in the shape of test262's `assert.throws(C, function () { … })`.
import { expect, it } from "vitest";
import { printedLines } from "./helpers/both-answers.js";

const HARNESS = `function assert(mustBeTrue, message) { if (mustBeTrue === true) return; throw message; }
assert.throws = function (expected, func, message) {
  try { func(); } catch (thrown) { if (thrown !== expected) throw "wrong " + thrown; return; }
  throw "no throw";
};
assert.twice = function (func) {
  try { func(); } catch (first) { try { func(); } catch (second) { throw "ran twice"; } }
};
`;

/** "ok", or what the script throws. */
const guarded = (statements: string) =>
  `${HARNESS}try { ${statements} console.log("ok"); } catch (e) { console.log("threw " + e); }`;

function inNode(source: string): string[] {
  const lines: string[] = [];
  new Function("console", source)({ log: (line: string) => lines.push(line) });
  return lines;
}

it.each([
  ["a throwing callback", `assert.throws("y", function () { throw "y"; });`],
  ["a callback that throws the wrong value", `assert.throws("y", function () { throw "z"; });`],
  ["a callback that does not throw", `assert.throws("y", function () { void 0; });`],
  ["a callback the callee runs twice", `assert.twice(function () { throw "x"; });`],
  [
    "two callbacks in sequence",
    `assert.throws("a", function () { throw "a"; });\nassert.throws("b", function () { throw "b"; });`,
  ],
  ["a module-function call", `function f() { throw "y"; }\nassert.throws("y", function () { f(); });`],
  ["an ambient call", `assert.throws("y", function () { Symbol(); });`],
  ["a parameter", `assert.throws("y", function (x) { throw "y"; });`],
  ["a returned value", `assert.throws("y", function () { return 1; });`],
  ["an arrow", `assert.throws("y", () => { throw "y"; });`],
  ["a script var read", `var n = 1;\nassert.throws("y", function () { if (n === 1) throw "y"; });`],
  ["a script let write", `let m = 0;\nassert.throws("y", function () { m = 1; throw "y"; });`],
  ["a script const read", `const c = "y";\nassert.throws("y", function () { throw c; });`],
])("#7195 %s runs as in Node", async (_, statements) => {
  const source = guarded(statements);
  expect(await printedLines(source)).toEqual(inNode(source));
});
