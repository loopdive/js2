// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10850: what an object holds under one symbol is not read under another. */
import { expect, it } from "vitest";
import { answerIn, compiled, engineAnswerOf } from "./helpers/sealed-programs.js";

const KEYS = "var a = Symbol(), b = Symbol();";

it.each([
  ["a local object", `${KEYS} function test() { var o = {}; o[a] = 1; return String(o[b]) + o[a]; }`],
  ["a literal", `${KEYS} function test() { var o = { [a]: 5 }; return String(o[b]) + o[a]; }`],
  [
    "symbols of the language",
    `function test() { var o = {}; o[Symbol.iterator] = [1, 2]; return String(o[Symbol.match]); }`,
  ],
  [
    "instances of a class",
    `${KEYS} class P { constructor(v) { this[a] = v; this[b] = v + 1; this.z = 1; } get() { return this[a] * 10 + this[b]; } }
     function test() { return [new P(3).get(), new P(4).get(), new P(5).z].join(); }`,
  ],
  [
    "a store, a pattern and a delete",
    `${KEYS} var o = {}; o[a] = "x";
     function test() {
       var r = "" + o[b]; o[b] = 3; var { [a]: p, [b]: q } = o;
       return r + p + q + (a in o) + delete o[a] + o[b] + o[a];
     }`,
  ],
  [
    "defined properties of two types",
    `${KEYS} var o = {}; Object.defineProperty(o, a, { value: "x" }); Object.defineProperty(o, b, { value: 2 });
     function test() { return o[a] + 1 + (o[b] + 1); }`,
  ],
  [
    "a getter under one and a setter under the other",
    `${KEYS} class P { constructor(x) { this.x = x; } get [a]() { return this.x; } set [b](v) { this.x = v; } }
     function test() { var p = new P(4); var r = p[a] + String(p[b]); p[b] = 5; return r + p.x; }`,
  ],
  [
    "a method that only one has",
    `${KEYS} class P { constructor(x) { this.x = x; } [a]() { return this.x; } }
     function test() { var p = new P(4); try { return p[a]() + p[b](); } catch (e) { return e instanceof TypeError; } }`,
  ],
  [
    "an own property and one of the prototype",
    `${KEYS} function F() { this[a] = 1; } F.prototype[b] = "t"; function test() { var f = new F(); return f[a] + f[b] + 1; }`,
  ],
  [
    "the text that names symbols in the compiler",
    `${KEYS} function test() { var o = {}; o["@@symbol"] = 1; return String(o[b]) + o["@@symbol"]; }`,
  ],
])("tells them apart in %s", async (_, source) => {
  expect(await answerIn((await compiled(source, "real")).binary)).toBe(engineAnswerOf(source));
});
