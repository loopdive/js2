// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
/** Each case compiles a whole program; a loaded box needs more than the default. */
const TIMEOUT = 180_000;

it(
  "concatenates arrays in a program that names Symbol",
  () =>
    agrees(`var a = [1]; var b = a.concat([2], 3); var s = Symbol.iterator; var out = b.length + ":" + b.join(",");`),
  TIMEOUT,
);

it(
  "spreads an array-like object whose @@isConcatSpreadable is truthy, holes kept",
  () =>
    agrees(`
    var o = { length: 3, 0: "x", 2: "z" };
    o[Symbol.isConcatSpreadable] = "yes";
    var r = [1].concat(o);
    var out = r.length + ":" + r[1] + ":" + r.hasOwnProperty("2") + ":" + r[3];
  `),
  TIMEOUT,
);

it(
  "keeps an array whose @@isConcatSpreadable is falsy whole, receiver and argument alike",
  () =>
    agrees(`
    var a = [1, 2];
    a[Symbol.isConcatSpreadable] = 0;
    var r = a.concat(a, [3]);
    var out = r.length + ":" + (r[0] === a) + ":" + (r[1] === a) + ":" + r[2];
  `),
  TIMEOUT,
);

it(
  "reads @@isConcatSpreadable through a getter once per item, in order",
  () =>
    agrees(`
    var order = "";
    function tagged(name, answer) {
      var o = { length: 1, 0: name };
      Object.defineProperty(o, Symbol.isConcatSpreadable, { get: function () { order += name; return answer; } });
      return o;
    }
    var r = [].concat(tagged("a", true), tagged("b", undefined), tagged("c", null));
    var out = order + ":" + r.length + ":" + r[0];
  `),
  TIMEOUT,
);

it(
  "reads a spread object's length with LengthOfArrayLike",
  () =>
    agrees(`
    var o = { length: { valueOf: function () { return 2; } }, 0: "a", 1: "b" };
    o[Symbol.isConcatSpreadable] = true;
    var negative = { length: -5, 0: 1 };
    negative[Symbol.isConcatSpreadable] = true;
    var r = [].concat(o), s = [9].concat(negative);
    var out = r.length + ":" + r[1] + ":" + s.length;
  `),
  TIMEOUT,
);

it(
  "never spreads a primitive, and spreads a function value by its length",
  () =>
    agrees(`
    var s = Symbol("s");
    function f(p, q) {}
    f[Symbol.isConcatSpreadable] = true;
    var r = [].concat("ab", 1, s, f);
    var out = r.length + ":" + r[0] + ":" + (r[2] === s) + ":" + r.hasOwnProperty("3");
  `),
  TIMEOUT,
);

it(
  "concatenates where a source binding shadows Symbol",
  () => agrees(`var Symbol = 1; var r = [1].concat([2]); var out = r.length === 2 ? "ok" : "no";`),
  TIMEOUT,
);
