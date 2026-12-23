// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8832 — a program that replaces one member of a built-in (`Math.random = f`) keeps the direct call of the others.
// Each program computes `out` and is checked against node, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts).
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { ts } from "../src/frontend/typescript.js";
import { foldsBuiltinMember } from "../src/ir/realm/builtin-global-binding.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const SEEDED = "Math.random = function () { return 0.5; };\n";

/** Whether `Math.floor(1);` after `source` is the built-in's direct call. */
function foldsFloor(source: string): boolean {
  const ast = analyzeMultiSource({ "./entry.js": `${source}\nMath.floor(1);` }, "./entry.js", undefined, {
    allowJs: true,
  });
  const call = (ast.entryFile.statements.at(-1) as ts.ExpressionStatement).expression as ts.CallExpression;
  const callee = call.expression as ts.PropertyAccessExpression;
  return foldsBuiltinMember(ast.checker, ast.sourceFiles)(callee.expression as ts.Identifier);
}

describe("#8832 — which writes leave Math.floor the built-in", () => {
  it.each([
    ["a store", "Math.random = 1;"],
    ["a compound store", "Math.random += 1;"],
    ["++", "Math.random++;"],
    ["delete", "delete Math.random;"],
    ["a destructuring target", "[Math.random] = [1];"],
    ["a for-in target", "for (Math.random in {a: 1});"],
  ])("another key: %s", (_label, source) => {
    expect(foldsFloor(source)).toBe(true);
  });

  it.each([
    ["the same key", "Math.floor = 1;"],
    ["delete of the same key", "delete Math.floor;"],
    ["an alias", "Math.random = 1; var M = Math; M.floor = 1;"],
    ["an alias that writes nothing", "Math.random = 1; var M = Math;"],
    ["defineProperty", 'Math.random = 1; Object.defineProperty(Math, "floor", {value: 1});'],
    ["setPrototypeOf", "Math.random = 1; Object.setPrototypeOf(Math, {});"],
    ["this of the replaced member", "Math.random = function () { this.floor = 1; }; Math.random();"],
    ["this it answers", "Math.random = function () { return this; }; Math.random().floor = 1;"],
    [
      "a setter the store runs",
      'Object.defineProperty(Object.prototype, "s", {set(v) { this.floor = v; }}); Math.s = 1;',
    ],
    ["a key no one spells", "Math.random = 1; function set(o, k, v) { o[k] = v; }"],
    ["a computed key of Math", 'Math.random = 1; Math["flo" + unknown] = 1;'],
    ["with", "Math.random = 1; with ({}) {}"],
  ])("not: %s", (_label, source) => {
    expect(foldsFloor(source)).toBe(false);
  });
});

describe("#8832 — programs that replace a member of a built-in agree with node", () => {
  it.each([
    [
      "the untouched members answer numbers a sum takes",
      `${SEEDED}function f(n) { var s = 0; for (var i = 0; i < n; i++) s += Math.sqrt(i) + Math.floor(i / 2); return s; }
var out = f(5) + Math.max(Math.random(), 0.25);`,
    ],
    [
      "a member of the program's own beside built-in ones",
      "Math.clamp = function (x) { return Math.min(Math.max(x, 0), 1); };\nvar out = Math.clamp(3) + Math.floor(1.5);",
    ],
    [
      "the replaced member replaces another when it runs",
      "Math.random = function () { this.floor = function () { return 42; }; return 1; };\nMath.random();\nvar out = Math.floor(1.5);",
    ],
    ["an alias", `${SEEDED}var M = Math; M.floor = function () { return 7; };\nvar out = Math.floor(1.5);`],
    [
      "defineProperty",
      `${SEEDED}Object.defineProperty(Math, "floor", { value: function () { return 9; } });\nvar out = Math.floor(1.5);`,
    ],
    [
      "a key joined at run time",
      `${SEEDED}var k = ["flo", "or"].join(""), o = Math; o[k] = function () { return 10; };\nvar out = Math.floor(1.5);`,
    ],
    [
      "a setter on Object.prototype",
      `Object.defineProperty(Object.prototype, "hook", { set: function (v) { this.floor = v; } });
Math.hook = function () { return 11; };\nvar out = Math.floor(1.5);`,
    ],
    [
      "delete",
      `${SEEDED}delete Math.floor;\nvar out = 0;\ntry { Math.floor(1.5); } catch (e) { out = e instanceof TypeError ? 3 : 4; }`,
    ],
  ])(
    "%s",
    // A fresh realm: each program writes a built-in, which must not reach this worker.
    (_label, source) => agreesWithNode(`${source}\nout = "" + out;`, true, runnerOptions(), freshRealmOut),
    SLOW,
  );
});
