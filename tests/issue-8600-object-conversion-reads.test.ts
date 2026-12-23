// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8600 — a program that reads or tests `toString`, `valueOf` or `toLocaleString` of an object holds Object.prototype's.
// An object that declares the method itself needs none, and one without Object.prototype on its chain has none.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { mayReadRootOf } from "../src/ir/dynamic/source-member-owners.js";
import { foldsBuiltinMember, pristineBuiltinGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { programObjects } from "../src/ir/objects/source-plain-objects.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;

const holdsObject = (source: string): boolean => {
  const { checker, sourceFiles } = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
  const globals = {
    isPristineGlobal: pristineBuiltinGlobal(checker, sourceFiles),
    foldsBuiltinMember: foldsBuiltinMember(checker, sourceFiles),
  };
  const lane = { mayReadRoot: mayReadRootOf(checker) };
  return programObjects(sourceFiles, false, globals, undefined, undefined, undefined, lane).realmFamilies.has("object");
};

describe("#8600 agrees with node", () => {
  it.each([
    ["a presence test of toString", `var out = "" + ("toString" in {});`],
    ["a presence test of toLocaleString", `var out = "" + ("toLocaleString" in {});`],
    [
      "a presence test after the method is deleted",
      `delete Object.prototype.toString; delete Object.prototype.toLocaleString; var P = Object.prototype;
var out = "" + ("toString" in {}) + ("toString" in []) + ("toLocaleString" in {}) + Reflect.has({}, "toString") + ("valueOf" in {});
delete P.valueOf; out += "valueOf" in {};`,
    ],
    ["a presence test without Object.prototype", `var out = "" + ("toString" in Object.create(null));`],
    ["the type of the method", `var out = typeof ({}).toString;`],
    ["a call of each method", `var o = { x: 1 }; var out = o.toString() + o.toLocaleString() + (o.valueOf() === o);`],
    ["a read without Object.prototype", `var out = "" + Object.create(null).toString;`],
    [
      "one method for every object, an own one before it",
      `function read(x) { return x.toString; }
var a = { x: 1 }; var out = "" + (read(a) === read({})) + a["toString"]();
a.toString = 5; out += a.toString;`,
    ],
    [
      "an own method that only some of the values have",
      `var a = Math.max(1, 2) > 1 ? {} : { toString() { return "q"; } }, b = [{ toString() { return "t"; } }, { a: 1 }], c = {};
if (c.zz) c.toString = function () { return "n"; };
var out = a.toString() + c.toString(); for (var i = 0; i < 2; i++) out += b[i].toString();`,
    ],
    [
      "a value of another type than the binding's first",
      `var a = [1]; a = { b: 1 }; var b = { toString() { return "b"; } }; b = {};
function P() {} P.prototype.toString = function () { return "p"; }; P.prototype = {};
function f(x = 5) { return x.toString(); } var out = a.toString() + b.toString() + new P().toString() + f({});`,
    ],
    [
      "a value of another type than the first declaration's",
      `var o = { toString() { return "a"; } }; var o = {}; var e = new Error("a"), out = o + e.toString(); var e = { b: 1 };
function f() { var a = [1]; var a = {}; return a.toString(); }
var p = { toString() { return "p"; } }; for (var p of [{}]); var q = [1]; var { q } = { q: {} };
out += e.toString() + f() + p.toString() + q.toString();`,
    ],
    [
      "a literal that spreads a value of another type than its binding's first",
      `var x = { toString() { return "x"; } }; x = { a: 1 }; var y = { ...x }, z = { b: 2, ...x };
var w = { ...(x.a ? {} : { toString() { return "w"; } }) }, out = y.toString() + z.toString() + w.toString();`,
    ],
    [
      "an instance of a class name that holds another class",
      `var C = class { toString() { return "C"; } }; var C = class {};
function f(D = class { toString() { return "D"; } }) { return new D().toString(); }
var A = class { toString() { return "A"; } }; var A = class {}; class B extends A {}
var ns = { E: class { toString() { return "E"; } } }; ns.E = class {};
function g(F = Error) { return new F("a").toString(); }
function h(x) { return x instanceof C ? x.toString() : "no"; }
var out = new C().toString() + f(class {}) + new B().toString() + new ns.E().toString() + g(function () {}) + h(new C());`,
    ],
    [
      "a name narrowed to a Symbol and then changed",
      `var m = Symbol("s"), out = ""; function change() { m = { a: 1 }; }
if (typeof m === "symbol") { change(); out = m.toString(); }`,
    ],
    [
      "the method taken by a pattern",
      `var { toString: a } = {}, b; ({ valueOf: b } = {}); var out = typeof a + typeof b;`,
    ],
    [
      "the method taken by nested patterns, a for-of head and with a default",
      `var a, b, c, d; ({ x: { valueOf: a } } = { x: {} }); [{ toString: b }] = [{}]; for ({ valueOf: c } of [{}]) ;
({ "toString": d = 5 } = {}); var out = typeof a + typeof b + typeof c + typeof d;`,
    ],
    [
      "a method deleted from in front of it",
      `var o = { toString() { return "z"; } }; delete (o.toString); delete Number.prototype.toString;
var out = o.toString() + new Number(1).toString();`,
    ],
  ])("%s", (_name, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);
});

it.each([
  ["a read", "export const o = { a: 1 }; export const v = o.toString();", true],
  ["an own method", 'export const o = { toString() { return "z"; } }; export const v = o.toString();', false],
  ["a redeclared name", "export {}; var o = [1]; var o: any = {}; o.toString();", true],
  ["a literal with a spread", "const x = { toString() {} }; export const v = { ...x }.toString();", true],
  ["an own property", "export const o = { toString: 5 }; export const v = o.toString;", false],
  ["an array's own method", "export const v = [1].toString();", false],
  ["a Symbol", 'export const f = (m: any) => (typeof m === "symbol" ? m.toString() : 1);', false],
  ["an untyped receiver", "export const f = (m: any) => m.toString();", true],
  ["a deleted own method", "export const o: any = { toString() {} }; delete o.toString;", true],
  ["a write", "export const o: any = {}; o.toString = 5;", false],
  ["a write by a pattern", "export const o: any = {}; [o.toString] = [5];", false],
  ["a compound write", "export const o: any = {}; o.toString += 5;", true],
  ["an optional own method", "export const o: { toString?(): string } = {}; export const v = o.toString;", true],
  ["a class's own method", 'class A { toString() { return "A"; } } export const v = new A().toString();', false],
  [
    "a class's inherited method",
    "class A { toString() {} } class B extends A {} export const v = new B().toString();",
    false,
  ],
  ["a class in a variable", "const A = class { toString() {} }; export const v = new A().toString();", false],
  [
    "a redeclared class",
    "export {}; var A = class { toString() {} }; var A: any = class {}; new A().toString();",
    true,
  ],
  ["a class of itself", "var A = class extends A { toString() {} }; export const v = new A().toString();", true],
  ["an error's method", 'export const e = new TypeError("a"); export const v = e.toString();', false],
  ["a RegExp's method", 'export const v = new RegExp("a").toString();', false],
  ["a pattern's element", "const { valueOf: v } = {} as any; export { v };", true],
  ["a literal's own key", "export const o = { valueOf: 5 };", false],
  ["an error's other method", 'export const v = new Error("a").valueOf();', true],
])("holds Object.prototype for %s: %s", (_name, source, held) => expect(holdsObject(source)).toBe(held), SLOW);

// The checker's answer only decides what the program holds. Where a guard narrowed a parameter that a call changes after
// it, the method's call must end by name: any answer but node's would be wrong.
it(
  "ends by name for a call on a narrowed parameter",
  () =>
    abortsAtRunTime(
      `function f(m) { function change() { m = { a: 1 }; } if (typeof m === "symbol") { change(); return m.toString(); } }
var out = f(Symbol("s"));`,
      runnerOptions(),
      "member read 'toString' of an object without it: Object.prototype's own, which the realm lacks",
      freshRealmOut,
    ),
  SLOW,
);
