// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7448 — a call may leave out an argument that a JSDoc comment gives a type. The parameter is `undefined` then, whatever
// the comment says.
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const H = "/** @param {number} x */\nfunction h(x) { return x + 1; }\n";
const XY = "/**\n * @param {number} x\n * @param {number} y\n */\n";

const CASES: Record<string, string> = {
  "omitted directly": `${H}export function g() { return h(); }`,
  "omitted through a caller": `${H}function c() { return h(); }\nexport function g() { return c(); }`,
  "omitted at one site, passed at another": `${H}export function g() { return h(); }\nexport function k() { return h(2); }`,
  "second of two parameters omitted": `${XY}function add(x, y) { return x + y; }
export function g() { return add(1); }
export function k() { return add(1, 2); }`,
  "second of two parameters omitted, compared to undefined": `${XY}function h(x, y) { return y === undefined ? 1 : 0; }
export function a() { return h(1); }`,
  "both of two parameters omitted": `/**
 * @param {number} a
 * @param {string} b
 */
function h(a, b) { return a === undefined && b === undefined ? 1 : 0; }
export function x() { return h(); }`,
  "arguments.length with an omitted argument": `${XY}function h(x, y) { return arguments.length * 10 + (y === undefined ? 1 : 0); }
export function a() { return h(1); }
export function b() { return h(1, 2); }`,
  "a loop bound by an omitted second argument": `/**
 * @param {number} a
 * @param {number} x
 */
function h(a, x) { var s = 0; for (var i = 0; i < x; i++) s += i; return s; }
export function g() { return h(1); }
export function k() { return h(2, 5); }`,
  "typeof guard on an omitted argument": `/** @param {number} x */
function h(x) { if (typeof x !== "number") return -1; return x * 2; }
export function a() { return h(); }
export function b() { return h(4); }`,
  "recursion that omits the argument": `/** @param {number} n */
function f(n) { if (n === undefined) return 100; if (n <= 0) return 1 + f(); return 1 + f(n - 1); }
export function a() { return f(3); }`,
  "nested declaration omitted": `export function a() {
  /** @param {number} x */
  function h(x) { return x === undefined ? -1 : x + 1; }
  return h();
}`,
  "omitted with a JSDoc result type": `/**
 * @param {number} x
 * @returns {number}
 */
function h(x) { return x + 1; }
export function a() { return h(); }
export function b() { return h(2); }`,
  "string parameter omitted": `/** @param {string} s */
function h(s) { return s + "!"; }
export function g() { return h() === "undefined!"; }`,
  "boolean parameter omitted": `/** @param {boolean} b */
function h(b) { return b === undefined; }
export function g() { return h(); }`,
  "omitted, and also used as a value": `${H}var f = h;\nvar o = { m: h };\nexport function g() { return h(); }\nexport function k() { return f(2) + o.m(3); }`,
  "omitted by `new`": `${H}export function g() { var o = new h(); return h(2) + typeof o; }`,
  "exported and omitted": `/** @param {number} x */\nexport function h2(x) { return x + 1; }\nexport function g() { return h2(); }`,
};

describe("#7448 a call leaves out an argument with a JSDoc type", () => {
  it.each(Object.entries(CASES))("%s", async (_name, source) => {
    const js2 = await js2Exports(source, { fileName: "omitted.js", allowJs: true, skipSemanticDiagnostics: true });
    for (const [name, answer] of Object.entries(nodeExports(source))) {
      // A boolean may come out of a program as 0 or 1.
      const expected = answer();
      const actual = js2[name]!();
      expect(typeof expected === "boolean" ? Boolean(actual) : actual, name).toBe(expected);
    }
  });
});
