// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9842 — slice, map, concat, `instanceof` and the like ask for a property under a well-known symbol only where the
// program can reach that symbol. Checked against node: each way to the symbol, and what holds without one.
import { describe, expect, it } from "vitest";
import { reachableSymbols } from "../src/ir/objects/well-known-symbol-reads.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const MADE = "function Made(length) { this.asked = length; }";
const showMade = `var made = [1, 2, 3].slice(1); var out = (made instanceof Made) + ":" + made.asked + ":" + made[0];`;
const define = (target: string, key: string, value: string) =>
  `Object.defineProperty(${target}, ${key}, { value: ${value}, configurable: true });`;

const REACHED: readonly (readonly [string, string])[] = [
  ["Symbol under another name", `${MADE} var S = Symbol; ${define("Array", 'S["spe" + "cies"]', "Made")} ${showMade}`],
  ["a member taken by a pattern", `${MADE} var { species: s } = Symbol; ${define("Array", "s", "Made")} ${showMade}`],
  [
    "what Symbol.valueOf answers",
    `${MADE} var s = Symbol.valueOf()["spe" + "cies"]; ${define("Array", "s", "Made")} ${showMade}`,
  ],
  [
    "the constructor of a symbol",
    `function A() {} var s = Symbol("x").constructor["hasIn" + "stance"]; ${define("A", "s", "function () { return true; }")}
var out = String(1 instanceof A);`,
  ],
  [
    "the constructor of Symbol.prototype",
    `${MADE} var s = Symbol.prototype.constructor["spe" + "cies"]; ${define("Array", "s", "Made")} ${showMade}`,
  ],
  [
    "Symbol of the global object",
    `${MADE} var S = globalThis["Sym" + "bol"], by = {}; by[S["spl" + "it"]] = function (text) { return text + "!"; };
var out = "ab".split(by) + "a1b".split(/\\d/).length;
${define("Array", 'S["spe" + "cies"]', "Made")} out += [1, 2].slice(1) instanceof Made;`,
  ],
  [
    "a list that is not spread and an object that is",
    `var list = [1, 2], other = { length: 2, 0: "a", 1: "b" }; list[Symbol.isConcatSpreadable] = false;
other[Symbol.isConcatSpreadable] = true; var all = [0].concat(list, other);
var out = all.length + ":" + (all[1] === list) + ":" + all[2] + all[3];`,
  ],
  [
    "Symbol.hasInstance",
    `function A() {} Object.defineProperty(A, Symbol.hasInstance, { value: function (v) { return v === 7; } });
var out = (7 instanceof A) + ":" + (new A() instanceof A);`,
  ],
];

/** Programs with a word that looks like a symbol, but no symbol. */
const WITHOUT_SYMBOLS: readonly (readonly [string, string])[] = [
  [
    "a property named species",
    `var animal = { species: "dog", isConcatSpreadable: true, hasInstance: 1 }; function A() {}
var out = "a1b2c".split(/\\d/).length + ":" + [1].concat([2], animal).length + [1, 2].slice(1) + (new A() instanceof A);`,
  ],
  [
    "the descriptors of an object",
    `var all = Object.getOwnPropertyDescriptors({ a: 1, b: 2 });
var out = [all.b.value, "a,b,c".split(/,/).length, "abc".match(/b/).index, "abc".search(/c/), "abc".replace(/b/, "d")].join();`,
  ],
];

const UNREACHED: readonly (readonly [string, string])[] = [
  [
    "arrays, beside a use of Symbol",
    `var tag = Symbol("t"), list = [1, , 3]; list[tag] = 1;
var out = [list.slice(1), list.concat([4], 5, { length: 9 }), list.map(function (x) { return x * 2; }),
  list.filter(function (x) { return x > 1; }), list.slice().splice(0, 2), [[1], 2].flat()]
  .map(function (a) { return a.length + ":" + (0 in a) + ":" + a.join() + (a[tag] === undefined); }).join("|");`,
  ],
  [
    "a class that extends Array, and a constructor that is another one",
    `var tag = Symbol("t"); class List extends Array {} var list = List.from([1, 2]);
var plain = [1, 2]; plain.constructor = List; var none = [3]; none.constructor = undefined;
var wrong = [4]; wrong.constructor = 1; var threw = ""; try { wrong.slice(); } catch (e) { threw = e.constructor.name; }
var out = [list.slice(), list.map(String), plain.concat(1), none.slice()]
  .map(function (a) { return (a instanceof List) + ":" + a.length; }).join("|") + threw + typeof tag;`,
  ],
  [
    "TypedArrays and a class that extends one",
    `var tag = Symbol("t"); class Bytes extends Uint8Array {} var bytes = new Bytes([1, 2, 3]), plain = new Uint8Array([4, 5]);
var out = [bytes.slice(1), bytes.subarray(1), plain.slice(1), plain.map(function (x) { return x + 1; })]
  .map(function (a) { return (a instanceof Bytes) + ":" + a.join(); }).join("|") + typeof tag;`,
  ],
  [
    "a comparison with Symbol.prototype",
    `function kind(v) { return typeof Symbol === "function" && v && v.constructor === Symbol && v !== Symbol.prototype ? "symbol" : typeof v; }
var out = kind(Symbol("a")) + kind({}) + [1].concat([2]).length;`,
  ],
  [
    "instanceof and what is no function",
    `var tag = Symbol("t"); function A() {} function B() {} B.prototype = Object.create(A.prototype);
function threw(target) { try { return String({} instanceof target); } catch (e) { return e.constructor.name; } }
var noPrototype = function () {}; noPrototype.prototype = 3;
var out = [new B() instanceof A, new A() instanceof B, 1 instanceof A, threw(1),
  threw(null), threw(noPrototype), threw(Object.create(A)), typeof tag].join();`,
  ],
];

describe("#9842 a property under a well-known symbol", () => {
  it.each(REACHED)(
    "the program reaches: %s",
    (_, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut),
    300_000,
  );
  it.each(WITHOUT_SYMBOLS)("%s", (_, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), 300_000);
  it.each(UNREACHED)(
    "the program does not: %s",
    (_, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut),
    300_000,
  );
});

describe("#9842 the symbols a source reaches", () => {
  const reached = (code: string, namesSymbol = true) => {
    const file = ts.createSourceFile("a.js", code, ts.ScriptTarget.Latest, true);
    return [...reachableSymbols([file], { namesSymbol, readsGlobal: () => false, realmFamilies: new Set() })].sort();
  };
  it.each([
    ["Symbol('x'); Symbol.for('y'); typeof Symbol", []],
    ["v !== Symbol.prototype; Symbol.prototype.toString.call(v)", []],
    ["x[Symbol.iterator]", ["iterator"]],
    ["Symbol.species", ["species", "split"]],
    ["S.species", ["species"]],
    ["Symbol.observable || '@@observable'", []],
    ["'hasInstance'", ["hasInstance"]],
  ])("%s", (code, names) => expect(reached(code)).toEqual(names));
  it.each([
    "use(Symbol)",
    "var p = Symbol.prototype",
    "(Symbol.prototype).constructor",
    "Symbol[k]",
    "Symbol.valueOf()",
    "Symbol(1).constructor",
    "Symbol.me",
  ])("%s: all", (code) => expect(reached(code)).toHaveLength(15));
  it("the keys of an object tell all that a built-in has", () => {
    expect(reached("Reflect.ownKeys(x)")).toHaveLength(14);
    expect(reached("Reflect[own + 'Keys'](x)")).not.toContain("isConcatSpreadable");
  });
  it("without the name of Symbol, no RegExp method has another one", () => {
    expect(reached("Reflect.ownKeys(x)", false)).not.toContain("split");
    expect(reached("({ species: 1 })", false)).toEqual(["species"]);
  });
});
