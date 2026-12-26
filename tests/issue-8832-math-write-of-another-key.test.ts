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

/** Whether `call` after `source` is the built-in's direct call. */
function folds(source: string, call = "Math.floor(1)"): boolean {
  const ast = analyzeMultiSource({ "./entry.js": `${source}\n${call};` }, "./entry.js", undefined, {
    allowJs: true,
  });
  const last = (ast.entryFile.statements.at(-1) as ts.ExpressionStatement).expression as ts.CallExpression;
  const callee = last.expression as ts.PropertyAccessExpression;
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
    expect(folds(source)).toBe(true);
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
    // A derived constructor's `this` is whatever object its parent returns, `Math` too.
    ["a field of a derived class", "Math.random = 1; class A extends B { floor = 1; }"],
    ["a computed field of a derived class", "Math.random = 1; class A extends B { [unknown] = 1; }"],
  ])("not: %s", (_label, source) => {
    expect(folds(source)).toBe(false);
  });

  it.each([
    ["a base class's field", "class A { floor = 1; }"],
    ["a static field", "class A extends B { static floor = 1; }"],
    ["a private field", "class A extends B { #floor = 1; }"],
    ["another field", "class A extends B { ceil = 1; }"],
  ])("a class that writes no Math.floor: %s", (_label, source) => {
    expect(folds(source)).toBe(true);
  });

  // The last column: the same call where the program writes no member of the built-in.
  it.each([
    ["random", "Math.floor = 1;", "Math.random()", true, true],
    ["pow", "Math.random = 1;", "Math.pow(2, 3)", true, true],
    ["a spread argument", "Math.random = 1;", "Math.max(...a)", false, true],
    ["an optional call", "Math.random = 1;", "Math.floor?.(1)", false, true],
    ["a method without a direct form", "Math.random = 1;", "Math.hypot(3, 4)", false, true],
    ["a method whose direct form is not exact", "Math.random = 1;", "Math.sinh(x)", false, true],
    ["an inherited method", "Math.random = 1;", 'Math.hasOwnProperty("floor")', false, true],
    ["JSON", "JSON.parse = 1;", "JSON.stringify(x)", false, true],
    ["Number", "Number.parseInt = 1;", "Number.isNaN(x)", false, true],
  ])("the form of the call decides: %s", (_label, source, call, beside, alone) => {
    expect([folds(source, call), folds("", call)]).toEqual([beside, alone]);
  });
});

/** A sloppy `this` may lead to `Math`, so the writes decide (#9631). */
const HOLDS_GLOBAL = "function sloppy() { return this === 1; }\n";

describe("#8890 — a write to an array that a constructor made reaches no built-in", () => {
  it.each([
    ["a typed array", "const t = new Uint8Array(4); function set(i, v) { t[i] = v; }"],
    ["a typed array no name holds", "new Float64Array(4)[unknown] = 1;"],
    ["an Array", "const a = new Array(4); a[unknown] = 1;"],
    ["a name two typed arrays share", "{ let t = new Uint8Array(4); t[unknown] = 1; } { let t = new Int32Array(4); }"],
    ["a key read from a typed array", "const t = new Uint8Array(4), a = [0]; for (let i = 0; i < 4; i++) a[t[i]]++;"],
    [
      "a key from a chain of them",
      "const h = new Int32Array(9), p = new Int32Array(9); let c = h[1]; c = p[c & 7]; p[c];",
    ],
  ])("Math.floor stays direct: %s", (_label, source) => {
    expect(folds(`${HOLDS_GLOBAL}${source}`)).toBe(true);
  });

  it.each([
    ["a constructor of the program", "function Uint8Array() { return Math; } new Uint8Array(4)[unknown] = 1;"],
    ["a constructor assigned", "Uint8Array = function () { return Math; }; new Uint8Array(4)[unknown] = 1;"],
    ["a constructor replaced on the global object", "globalThis.Uint8Array = F; new Uint8Array(4)[unknown] = 1;"],
    ["a name that is assigned too", "let t = new Uint8Array(4); t = unknown; t[unknown] = 1;"],
    ["a name that is a parameter too", "const t = new Uint8Array(4); function set(t) { t[unknown] = 1; }"],
    ["another constructor", "const t = new Thing(4); t[unknown] = 1;"],
    ["an element", "const a = new Array(Math); a[0][unknown] = 1;"],
    ["a key that is no index", "const t = new Uint8Array(4); a[t[unknown]];"],
    ["a key read from an Array", "const t = new Array(4); a[t[0]];"],
    ["a key read from a typed array of the program", "class Uint8Array {} const t = new Uint8Array(4); a[t[0]];"],
    [
      "a key that may be what a missing key stored",
      "const h = new Int32Array(1), t = new Uint8Array(4); t[h[5]] = unknown; a[t[h[5]]];",
    ],
    [
      "a constructor that a name of an array made by a replaced one writes",
      "globalThis.Uint8Array = F; var t = new Uint8Array(4); t.Array = G; new Array(4)[unknown] = 1;",
    ],
  ])("not: %s", (_label, source) => {
    expect(folds(`${HOLDS_GLOBAL}${source}`)).toBe(false);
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
    [
      "a field of a derived class whose parent returns Math",
      `${SEEDED}class B { constructor() { return Math; } }
class A extends B { floor = function () { return 12; }; }
var before = Math.floor(1.5);\nnew A();\nvar out = before + Math.floor(1.5);`,
    ],
    [
      "typed arrays written by key (#8890)",
      `var t = new Uint8Array(8), sums = new Float64Array(4), n = 0;
for (var i = 0; i < 8; i++) { t[i] = i * 37; sums[t[i] & 3] += Math.sqrt(i); }
for (var j = 0; j < 4; j++) n += Math.floor(sums[j] * 100);\nvar out = n;`,
    ],
    ...[
      [
        "Math.hypot in code that does not run",
        `function g(x) { return x > 9 ? Math.hypot(x, 1) : x + 1; } out = g(4);`,
      ],
      ["Math.sinh in code that does not run", `out = t[0] > 9 ? Math.sinh(1) : 5;`],
      ["an inherited method of Math", `out = Math.hasOwnProperty("floor");`],
      ["a method that Math lacks", `try { Math.nope(1); } catch (e) { out = e instanceof TypeError; }`],
      ["spread arguments", `var o = {}; Object.defineProperty(o, ...["a", { value: 7 }]); out = o.a;`],
    ].map(([label, tail]) => [
      `a write to a typed array next to ${label} (#8890)`,
      `var out, t = new Uint8Array(4);\nfunction set(i, v) { t[i] = v; }\nset(0, 3);\n${tail}`,
    ]),
    // Calls the direct forms do not cover: the realm answers them, as it does on the base.
    ["an inherited method", `${SEEDED}var out = Math.hasOwnProperty("floor");`],
    [
      "an inherited method in a function",
      `${SEEDED}function has(k) { return Math.hasOwnProperty(k); }\nvar out = has("floor") + "," + has("nope");`,
    ],
    [
      "a member Math does not have",
      `${SEEDED}var out;\ntry { Math.nope(1); } catch (e) { out = e instanceof TypeError; }`,
    ],
    [
      "a method without a direct form that never runs",
      `${SEEDED}var far = false;\nif (far) Math.hypot(3, 4);\nvar out = Math.floor(1.5);`,
    ],
    [
      "a spread that never runs",
      `${SEEDED}var far = false, a = [1, 2];\nif (far) Math.max(...a);\nvar out = Math.floor(1.5);`,
    ],
    [
      "a method whose direct form is refused, beside one that runs",
      `${SEEDED}function f(x) { return x > 5 ? Math.sinh(x) : Math.floor(x); }\nvar out = f(1.5);`,
    ],
    [
      "arguments that convert, in order",
      `${SEEDED}var log = "";
function v(n) { return { valueOf: function () { log += n; return n; } }; }
function f(x) { return Math.floor(x) + "," + Math.max(x, 1) + ";"; }
var out = Math.atan2(v(1), v(2)) + Math.max(v(3), v(4), v(5)) + Math.pow(v(2), v(3)) + Math.sqrt(v(4), v(9)) + log
  + f([3]) + f("4") + f(undefined) + f(null) + f(true) + f(function () {});`,
    ],
    [
      "JSON.stringify of a value without a representation",
      `JSON.parse = function () { return 0; };\nfunction q(s) { return JSON.stringify(s); }
var out = [q(undefined), q(function () {}), q({ toJSON: function () {} }), q({ a: [undefined] }), JSON.parse()].join(";");`,
    ],
  ])(
    "%s",
    // A fresh realm: each program writes a built-in, which must not reach this worker.
    (_label, source) => agreesWithNode(`${source}\nout = "" + out;`, true, runnerOptions(), freshRealmOut),
    SLOW,
  );
});
