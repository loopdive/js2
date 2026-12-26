// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9433: the objects of a literal whose properties the program only names are structs, like those of a constructor. */
import { describe, expect, it } from "vitest";
import { checkLiterals, engineAnswerOf, POINT, run, textOf } from "./helpers/sealed-programs.js";

const TREE = `
function tree(d, tag) {
  if (d === 0) return { array: [0, 1, 2], string: "leaf " + tag };
  return { left: tree(d - 1, tag), right: tree(d - 1, tag + 1) };
}`;
const LEAF = `{ array: [0, 1, 2], string: "leaf " + tag }`;
const FORK = "{ left: tree(d - 1, tag), right: tree(d - 1, tag + 1) }";
const program = (code: string, value = "o.a"): string =>
  `${POINT}${code} function test() { var p = new P(1, 2); return ${value} + " " + p.who(); }`;

describe("#9433 object literals as structs", { timeout: 120_000 }, () => {
  it("makes no property table for the tree of Octane's splay", async () => {
    const source = `${TREE}${POINT} var kept = new P(null, 1);
      function test() { kept.x = tree(3, 7); return typeof kept.x + kept.y; }`;
    await checkLiterals(source, [LEAF, FORK]);
    expect(await textOf(source, "tree")).not.toContain("define_data");
  });

  it.each([
    [
      "the fields of a tree",
      `${TREE} function sum(t) { return t.left.right.string + t.right.left.array[2] + t.right.left.array.length; }`,
      "sum(tree(2, 5))",
      [LEAF, FORK],
    ],
    ["one that is stored in", "var o = { a: 1, b: 2 }; o.a = 3; o.b += o.a; o.a++;", "o.a + o.b", ["{ a: 1, b: 2 }"]],
    [
      "fields of several types",
      "var o = { a: 1 }; var b = o.a; o.a = 'x'; o.a = null; o.a = undefined;",
      "o.a + b",
      ["{ a: 1 }"],
    ],
    ["a field that comes later", "var o = { a: 1 }; var b = o.c; o.c = 5;", "b + o.c", ["{ a: 1 }"]],
    ["an empty literal", "var o = {}; var b = o.c; o.c = 5;", "b + o.c", ["{}"]],
    ["a missing property", "var o = { a: 1 };", "o.zzz", ["{ a: 1 }"]],
    [
      "a number, a Boolean and a function of a local",
      "function f() { var o = { a: 1, b: true, f: function () { return 5; } }; return o.a + ' ' + o.b + o.f(); } function g() { const q = { n: 2 }; return q.n; }",
      "f() + g()",
      ["{ a: 1, b: true, f: function () { return 5; } }", "{ n: 2 }"],
    ],
    ["a member of the literal itself", "function f() { return { a: 1 }.a; }", "f()", ["{ a: 1 }"]],
    ["what Object.prototype has", "Object.prototype.up = 4; var o = { a: 1 }; o.b = o.up;", "o.up + o.b", ["{ a: 1 }"]],
    [
      "a field over one of Object.prototype",
      "Object.prototype.up = 4; var o = { up: 1 }, q = { a: 2 }; if (o.up > 5) q.up = 6;",
      "o.up + q.up",
      ["{ a: 2 }", "{ up: 1 }"],
    ],
    [
      "the order of the properties",
      "var s = ''; function n(x) { s += x; return x; } var o = { b: n('b'), a: n('a') };",
      "s + o.a + o.b",
      ["{ b: n('b'), a: n('a') }"],
    ],
    [
      "a value that throws",
      "var s; function n() { throw 7; } try { s = { a: 1, b: n() }; } catch (e) { s = { a: e, b: 0 }; }",
      "s.a",
      ["{ a: 1, b: n() }", "{ a: e, b: 0 }"],
    ],
    ["strings as keys and short properties", "var x = 1, o = { 'a-b': 2, x };", "o['a-b'] + o.x", ["{ 'a-b': 2, x }"]],
    [
      "a function that is called on it",
      "var o = { a: 3, f: function () { return this.a; } };",
      "o.f() + o.f.name",
      ["{ a: 3, f: function () { return this.a; } }"],
    ],
    ["an arrow function", "var o = { a: 3, f: (x) => x + 1 };", "o.f(o.a) + o.f.name", ["{ a: 3, f: (x) => x + 1 }"]],
    [
      "itself as a value",
      "var o = { a: 3, self: null }; o.self = o;",
      "o.self.self.a + (o.self === o)",
      ["{ a: 3, self: null }"],
    ],
    [
      "one of two literals",
      "function m(c) { return c ? { a: 1 } : { b: 2, a: 3 }; }",
      "m(true).a + m(false).a + m(true).b",
      ["{ a: 1 }", "{ b: 2, a: 3 }"],
    ],
    [
      "a literal or an instance",
      "function m(c) { return c ? { x: 1 } : new P(5, 6); }",
      "m(true).x + m(false).x",
      ["{ x: 1 }"],
    ],
    [
      "a literal or a primitive",
      "function m(c) { return c ? { length: 1 } : 'abc'; }",
      "m(true).length + m(false).length",
      ["{ length: 1 }"],
    ],
    [
      "one that may be null",
      "function m(c) { return c ? { a: 1 } : null; } function n() { try { m(false).a; } catch (e) { return e instanceof TypeError; } }",
      "n() + m(true).a",
      ["{ a: 1 }"],
    ],
    [
      "typeof, truth and identity",
      "var o = { a: 1 }, q = { a: 1 };",
      "typeof o + !o + (o === q) + (o == o) + (o ? 1 : 2)",
      ["{ a: 1 }", "{ a: 1 }"],
    ],
    [
      "instanceof",
      "var o = { a: 1 };",
      "(o instanceof Object) + ' ' + (o instanceof P) + (o instanceof Array)",
      ["{ a: 1 }"],
    ],
    [
      "one in an array",
      "var s = 0, list = [{ a: 1 }, { a: 2 }]; for (var i = 0; i < list.length; i++) s += list[i].a;",
      "s",
      ["{ a: 1 }", "{ a: 2 }"],
    ],
    [
      "one in a closure",
      "function m() { var o = { n: 0 }; return function () { return ++o.n; }; } function n() { var f = m(), g = m(); f(); return f() + g(); }",
      "n()",
      ["{ n: 0 }"],
    ],
    [
      "one in a loop",
      "var last = null; for (var i = 0; i < 5; i++) last = { up: last, i: i };",
      "last.up.up.i",
      ["{ up: last, i: i }"],
    ],
  ])("reads %s", (_, code, value, literals) => checkLiterals(program(code, value), literals));

  it.each([
    ["a key that is computed", "var k = 'a', o = { [k]: 1 };"],
    ["an index", "var o = { 0: 5, a: 1 };", "o[0]"],
    ["an accessor", "var o = { get a() { return 4; } };"],
    ["a method", "var o = { b: 1, a() { return this.b; } };", "o.a()"],
    ["a prototype", "var o = { __proto__: P.prototype, a: 1 };", "o.who()"],
    ["a spread", "var q = { a: 1 }, o = { ...q };"],
    ["the same key twice", "var o = { a: 1, a: 2 };"],
    ["an unknown key", "var o = { a: 1 }; function k(i) { return 'ab'[i]; }", "o[k(0)] + o[k(1)]"],
    ["for-in", "var s = '', o = { b: 1, a: 2 }; for (var k in o) s += k;", "s"],
    ["in", "var o = { a: 1 };", "('a' in o) + ' ' + ('b' in o)"],
    ["delete", "var o = { a: 1 }; delete o.a;"],
    ["Object.keys", "var o = { b: 1, a: 1 };", "Object.keys(o).join()"],
    ["Object.assign", "var o = Object.assign({ a: 1 }, { b: 2 });", "o.a + o.b"],
    ["Object.freeze", "var o = { a: 1 }; Object.freeze(o); o.a = 2;"],
    ["Object.prototype.toString", "var o = { a: 1 };", "Object.prototype.toString.call(o)"],
    ["hasOwnProperty", "var o = { a: 1 };", "o.hasOwnProperty('a') + ' ' + o.hasOwnProperty('b')"],
    ["a descriptor", "var o = {}; Object.defineProperty(o, 'a', { value: 6 });"],
    ["a descriptor in a variable", "var o = {}, d = { value: 6, enumerable: true }; Object.defineProperty(o, 'a', d);"],
    ["Object.create", "var o = Object.create({ a: 8 });"],
    ["the prototype of a constructor", "function F() {} F.prototype = { a: 9 }; var o = new F();"],
    ["JSON.stringify", "var o = { b: 1, a: [2] };", "JSON.stringify(o)"],
    ["text", "var o = { a: 1 };", "('' + o)"],
    ["valueOf", "var o = { valueOf: function () { return 5; } };", "(o * 2 + (o < 6))"],
    ["toString", "var o = { toString: function () { return 'T'; } };", "(o + '!')"],
    ["a loose comparison", "var o = { valueOf: function () { return 5; } };", "(o == 5)"],
    ["a pattern", "var { a } = { a: 3 }, o = { a: a };"],
    ["a parameter's pattern", "function f({ a, b = 2 }) { return a + b; }", "f({ a: 1 })"],
    [
      "an iterator's results",
      "var n = 0, it = {}; it[Symbol.iterator] = function () { return { next: function () { return { value: n, done: n++ > 2 }; } }; }; var s = ''; for (var v of it) s += v;",
      "s",
    ],
    ["an array-like", "var o = { length: 2, 0: 'x', 1: 'y' };", "Array.prototype.join.call(o, '-')"],
    [
      "a length alone",
      "var o = { length: 2 };",
      "Array.prototype.slice.call(o).length + Array.from({ length: 3 }).length",
    ],
    ["the arguments of apply", "function f() { return arguments.length; }", "f.apply(null, { length: 2 })"],
    ["a constructor's result", "function F() { return { a: 5 }; } var o = new F();"],
    ["getPrototypeOf", "var o = { a: 1 };", "(Object.getPrototypeOf(o) === Object.prototype)"],
    [
      "an accessor of Object.prototype",
      "Object.defineProperty(Object.prototype, 'z', { get: function () { return this.a + 1; } }); var o = { a: 1 };",
      "o.z",
    ],
    [
      "a setter of Object.prototype",
      "var s = 0; Object.defineProperty(Object.prototype, 'z', { set: function (v) { s = v; } }); var o = { a: 1 }; o.z = 3;",
      "s + ' ' + o.z",
    ],
    ["the names of `with`", "var s; with ({ a: 1, f: function () { return 3; } }) { s = a + f(); }", "s"],
    ["a set prototype", "var o = { a: 1 }; Object.setPrototypeOf(o, { b: 2 });", "o.b"],
    ["one that is thrown", "var s; try { throw { a: 4 }; } catch (e) { s = e.a; }", "s"],
    [
      "an own iterator",
      "function R(v, d) { this.value = v; this.done = d; } function it() { var n = 0, i = { next: function () { return { value: n, done: n++ > 2 }; } }, o = {}; o[Symbol.iterator] = function () { return i; }; return o; }",
      "[...it()].length",
    ],
    [
      "a pattern of an own iterator",
      "function R(v, d) { this.value = v; this.done = d; } function it() { var n = 0, i = { next: function () { return { value: n, done: n++ > 2 }; } }, o = {}; o[Symbol.iterator] = function () { return i; }; return o; }",
      "(function () { var [a, b] = it(); return a + b; })()",
    ],
    [
      "what yield* gets",
      "function R(v, d) { this.value = v; this.done = d; } function it() { var n = 0, i = { next: function () { return { value: n, done: n++ > 2 }; } }, o = {}; o[Symbol.iterator] = function () { return i; }; return o; } function* g() { yield* it(); }",
      "[...g()].length",
    ],
    [
      "the instances that an own iterator gives",
      "function R(v, d) { this.value = v; this.done = d; } function it() { var n = 0, i = { next: function () { return new R(n, n++ > 2); } }, o = {}; o[Symbol.iterator] = function () { return i; }; return o; }",
      "(function () { var s = ''; for (var v of it()) s += v; return s; })()",
    ],
    // (#9512, #9530) Literals beside classes with getters and private fields.
    [
      "a literal in a private field and in a getter",
      "class C { #p; constructor(v) { this.#p = { a: v, b: 'b' }; } get pair() { return this.#p; } get sum() { return this.#p.a + this.pair.b; } } var c = new C(3), o = { a: c.sum, c: c };",
      "[o.a, o.c.pair.a, o.c.pair.b, c.sum].join()",
    ],
    [
      "one variable for a literal and an instance with a getter",
      "class C { constructor(v) { this.b = v; } get a() { return this.b * 2; } } var s = ''; function f(o) { s += o.a + ':' + o.b + ' '; } f(new C(4)); f({ a: 1, b: 2 }); f(new C(5));",
      "s",
    ],
    [
      "functions that return a literal's or a getter's value to each other",
      "class C { constructor(v) { this.v = v; } get next() { return this.v > 0 ? { a: new C(this.v - 1).v } : { a: 9 }; } } function g(c) { 'use strict'; return c.next; } var o = g(new C(1));",
      "o.a + ' ' + g(new C(0)).a",
    ],
    [
      "a getter of Object.prototype",
      "Object.defineProperty(Object.prototype, 'z', { get: function () { return this.a; }, configurable: true }); var o = { a: 1 };",
      "o.z",
    ],
    [
      "a name of a private element as a key",
      "class C { #a = 1; get v() { return this.#a; } } var o = { '#a': 5, a: 2 };",
      "[o['#a'], o.a, new C().v].join()",
    ],
    [
      "a class prototype under a literal",
      "class C { constructor() { this.q = 1; } get w() { return this.a; } } var o = { __proto__: C.prototype, a: 7 };",
      "[o.w, new C().w, o.a].join()",
    ],
  ])("answers like node with %s", async (_, code, value = "o.a") => {
    const source = program(code, value);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});
