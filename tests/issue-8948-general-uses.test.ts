// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8948: what the analysis allows and a struct cannot answer. Only the constructor it reaches stays an ordinary one. */
import { describe, it } from "vitest";
import { check, POINT } from "./helpers/sealed-programs.js";

describe("#8948 uses that keep a constructor from having a struct", { timeout: 120_000 }, () => {
  const N = "function N(x) { this.x = x; }";
  it.each([
    ["new.target", "function N(x) { this.x = x; this.own = new.target === N; }", "new N(1).own"],
    [
      "Symbol.hasInstance",
      `${N} Object.defineProperty(N, Symbol.hasInstance, { value: function (v) { return v.x === 2; } });`,
      "[new N(1) instanceof N, new N(2) instanceof N]",
    ],
    ["getPrototypeOf", N, "Object.getPrototypeOf(new N(1)) === N.prototype"],
    ["a conversion to text", `${N} N.prototype.toString = function () { return "N" + this.x; };`, "String([new N(1)])"],
    ["Object.prototype.toString", N, "Object.prototype.toString.call(new N(1))"],
    ["Array.isArray", N, "Array.isArray(new N(1))"],
    ["isPrototypeOf", N, "N.prototype.isPrototypeOf(new N(1))"],
    ["valueOf of every object", N, "new N(1).valueOf().x"],
    ["concat", N, "[0].concat(new N(1)).length"],
    ["a getter", `${N} N.prototype = { get twice() { return this.x * 2; } };`, "new N(4).twice"],
    ["a rest of a pattern", N, "(function () { var { x, ...rest } = new N(1); return x; })()"],
    ["a rest of a parameter's pattern", N, "(function ({ x, ...rest }) { return x; })(new N(1))"],
    ["a rest of an inner pattern", N, "(function () { var { a: { x, ...rest } } = { a: new N(1) }; return x; })()"],
    ["an assigned pattern", N, "(function () { var x; ({ x } = new N(1)); return x; })()"],
    [
      "an iteration",
      `${N} N.prototype[Symbol.iterator] = function () { return [this.x][Symbol.iterator](); };`,
      "[...new N(1)][0]",
    ],
    [
      "a failing iteration",
      N,
      "(function () { try { for (var a of new N(1)); } catch (e) { return e instanceof TypeError; } })()",
    ],
    [
      "an array that makes its copies with it",
      N,
      "(function () { var a = [1, 2]; a.constructor = { [Symbol.species]: N }; return a.slice().x; })()",
    ],
    [
      "an array whose constructor it is",
      N,
      "(function () { var a = [1, 2]; a.constructor = N; return typeof a.map(function (v) { return v; }).x; })()",
    ],
    ["Array.of", N, "Array.of.call(N, 5)[0]"],
    ["a bound constructor", N, "(function () { var M = N.bind(null, 5); return new M().x; })()"],
    ["Reflect.construct", N, "Reflect.construct(N, [6]).x"],
    [
      "one of two constructors",
      `${N} function M(x) { this.x = -x; }`,
      "[N, M].map(function (F) { return new F(1).x; })",
    ],
    ["another object as its result", "function N(x) { this.x = x; if (x === 1) return { x: 9 }; }", "new N(1).x"],
    ["a primitive prototype", `${N} N.prototype = 1;`, "(new N(1) instanceof Object)"],
    ["an instance as a prototype", `${N} function M() {} var seven = new N(7); M.prototype = seven;`, "new M().x"],
  ])("makes no structs of a constructor with %s", async (what, declaration, value) => {
    await check(
      `${POINT}${declaration} function test() { var n = new N(3), p = new P(1, 2); return n.x + " " + ${value} + p.who() + p.x; }`,
      what === "an instance as a prototype" ? ["M", "P"] : ["P"],
    );
  });

  it.each([
    ["a conversion to a number", `${N} N.prototype.valueOf = function () { return this.x; };`, "new N(1) + 1"],
    ["a key", `${N} N.prototype.toString = function () { return "k"; };`, "({ k: 4 })[new N(1)]"],
  ])("(#10199) makes structs of a constructor with %s", (_what, declaration, value) =>
    check(`${POINT}${declaration} function test() { return new N(3).x + " " + ${value} + new P(1, 2).who(); }`, [
      "N",
      "P",
    ]),
  );
});
