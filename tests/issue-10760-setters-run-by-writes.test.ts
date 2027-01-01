// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10760: a built-in that only reads an object runs none of its setters, and one that stores runs those with its values. */
import { describe, expect, it } from "vitest";
import { engineAnswerOf, hadArrays, run } from "./helpers/sealed-programs.js";
import { checkClaims } from "./helpers/type-claims.js";

const TIMEOUT = { timeout: 120_000 };
const POINT = `function P(x) { this.x = x; } P.prototype.plus = function (o) { return new P(this.x + o.x); };`;

const answers = async (source: string): Promise<void> => {
  const answer = engineAnswerOf(source);
  for (const target of ["standalone", "linear"]) expect((await run(source, "real", { target })).answer).toBe(answer);
};

const agrees = async (source: string): Promise<void> => {
  await answers(source);
  expect((await checkClaims(`${source} test();`)).wrong).toEqual([]);
};

/** `a[k.key]` reads an array of the program as long as its key is a number. */
const program = (use: string): string =>
  `${POINT} var a = [1, 2, 3], out = ""; class K { constructor() { this.k = 1; } get key() { return this.k; } set key(k) { this.k = k; } }
   function test() { var k = new K(); k.key = 2; ${use} return a[k.key] + new P(1).plus(new P(2)).x + out; }`;

describe("#10760 built-ins that only read", TIMEOUT, () => {
  it.each([
    ["Array.isArray", `out += Array.isArray(k);`],
    ["isNaN", `out += isNaN(k);`],
    ["String", `out += String(k);`],
    ["JSON.stringify", `out += JSON.stringify(k);`],
    ["Object.assign from it", `out += Object.assign({}, k).k;`],
    ["Object.freeze", `Object.freeze(new K());`],
    ["methods that look for it", `var l = [k]; out += l.indexOf(k) + l.lastIndexOf(k) + l.includes(k);`],
    ["unshift", `var all = []; all.unshift(k); out += all.length;`],
    ["a conversion method", `k.toString = function () { return "k"; }; out += "" + k;`],
  ])("keeps what a setter gets beside %s", async (_, use) => {
    await agrees(program(use));
    expect(hadArrays()).toBe(true);
  });
});

describe("#10760 built-ins that store", TIMEOUT, () => {
  /** An object like an array, with a setter for one element, that remembers what it gets. */
  const LIKE = `var got = []; function like() { var o = { length: 3, 1: "b", 2: "a" };
    return Object.defineProperty(o, "0", { get() { return "c"; }, set(v) { got.push(v); this.last = v; }, configurable: true }); }`;
  const ends = `return got.join() + typeof o.last + o.last + new P(1).x;`;

  it.each([
    ["fill", `Array.prototype.fill.call(o, 7);`],
    ["push", `o.length = 0; Array.prototype.push.call(o, 7);`],
    ["unshift", `Array.prototype.unshift.call(o, true);`],
    ["reverse", `Array.prototype.reverse.call(o);`],
    ["sort", `Array.prototype.sort.call(o);`],
    ["shift", `Array.prototype.shift.call(o);`],
    ["splice", `Array.prototype.splice.call(o, 0, 1, 5);`],
    ["copyWithin", `Array.prototype.copyWithin.call(o, 0, 1);`],
    ["Object.assign", `Object.assign(o, [4]);`],
    ["Reflect.set", `Reflect.set(o, "0", false); Reflect.set({}, "0", null, o);`],
    ["Reflect.set through the prototype", `o = Object.create(o); Reflect.set(o, 0, 1.5);`],
  ])("runs the setter of an element in %s", (_, use) =>
    agrees(`${POINT} ${LIKE} function test() { var o = like(); ${use} ${ends} }`),
  );

  it("runs the setter of a length", () =>
    agrees(
      `${POINT} var got = []; class L { get length() { return 0; } set length(n) { this.last = n; got.push(typeof n); } }
       function test() { var o = new L(); Array.prototype.push.call(o, "a"); Array.prototype.pop.call(o); ${ends} }`,
    ));

  // `checkClaims` takes an instance of such a class for an ordinary array.
  it("runs the setter that a class of arrays has for an element", () =>
    answers(
      `${POINT} var got = []; class A extends Array {} Object.defineProperty(A.prototype, "0", { set(v) { got.push(v); this.last = v; }, configurable: true });
       function test() { var o = new A(); o.push("a"); o.unshift(2); ${ends} }`,
    ));

  it.each([
    ["RegExp.prototype[Symbol.match]", `RegExp.prototype[Symbol.match].call(o, "a");`],
    ["match", `"a".match(o);`],
    ["search", `"a".search(o);`],
  ])("runs the setter of `lastIndex` on what only looks like a regular expression in %s", (_, use) =>
    agrees(
      `${POINT} class R { constructor() { this.k = "s"; } get flags() { return "g"; } exec() { return null; } get lastIndex() { return this.k; } set lastIndex(n) { this.k = n; } }
       Object.setPrototypeOf(R.prototype, RegExp.prototype); function test() { var o = new R(); ${use} return String(o.k + 1) + new P(1).x; }`,
    ),
  );

  it("gives a setter the undefined of an element that has no getter", () =>
    agrees(
      `${POINT} var a = [10, 20, 30]; class K { constructor() { this.k = 1; } get length() { return 2; } get 0() { return 1; } set 1(v) { this.k = v; } }
       function test() { var o = new K(); Array.prototype.copyWithin.call(o, 1, 1); return String(a[o.k]) + (o.k + 1) + new P(1).x; }`,
    ));

  it("runs the setter that a set has for a length", () =>
    agrees(
      `${POINT} var last = 1; function test() { var s = new Set(); Object.defineProperty(s, "length", { get() { return "0"; }, set(n) { last = "L" + n; } });
       Array.prototype.push.call(s, 5); return typeof last + last + new P(1).x; }`,
    ));

  it.each([
    ["an operator that calls toString", "toString", `"" + o;`],
    ["an operator that calls valueOf", "valueOf", `o * 2;`],
    ["Math.abs", "valueOf", `Math.abs(o);`],
    ["JSON.stringify", "toJSON", `JSON.stringify(o);`],
  ])("runs the setter of a length where a getter gives a built-in that stores, with %s", (_, method, use) =>
    agrees(
      `${POINT} class M { constructor() { this.k = "s"; } get ${method}() { return Array.prototype.push; } get length() { return 1; } set length(n) { this.k = n; } }
       function test() { var o = new M(); ${use} return typeof o.k + o.k + (o.k + 1) + new P(1).x; }`,
    ),
  );

  it.each([
    ["split", "/a/", `"xay".split(r);`],
    ["matchAll", "/a/g", `for (var m of "xay".matchAll(r));`],
  ])("runs the setter of what `Symbol.species` gives in %s", (_, pattern, use) =>
    agrees(
      `${POINT} class R { constructor() { this.k = "s"; } get flags() { return "g"; } exec() { return null; } get lastIndex() { return 0; } set lastIndex(n) { this.k = n; } }
       function test() { var o = new R(); var r = ${pattern}; r.constructor = { [Symbol.species]: function () { return o; } }; ${use} return typeof o.k + o.k + (o.k + 1) + new P(1).x; }`,
    ),
  );
});
