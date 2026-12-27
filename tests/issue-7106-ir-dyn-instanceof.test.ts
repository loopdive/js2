// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — `v instanceof C` where both are known only at run time.
import { expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const SOURCE = `
  /** @param {any} v @param {any} C */
  function isInst(v, C) {
    return v instanceof C;
  }
  class MyTE extends TypeError {}
  var protoNotObject: any = function () {};
  protoNotObject.prototype = "not an object";
  var caught: any = null;
  try {
    var o: any = null;
    o.x;
  } catch (e) {
    caught = e;
  }
  // 0 false, 1 true, 2 threw a TypeError, 3 threw something else.
  function code(v: any, C: any): number {
    try {
      return isInst(v, C) ? 1 : 0;
    } catch (e) {
      return e instanceof TypeError ? 2 : 3;
    }
  }
  export function typeErrorIsTypeError(): number { return code(new TypeError("a"), TypeError); }
  export function rangeErrorIsRangeError(): number { return code(new RangeError("a"), RangeError); }
  export function errorIsError(): number { return code(new Error("a"), Error); }
  export function caughtIsTypeError(): number { return code(caught, TypeError); }
  export function rangeErrorIsNotTypeError(): number { return code(new RangeError("a"), TypeError); }
  export function plainObjectIsNotTypeError(): number { return code({}, TypeError); }
  export function numberIsNotTypeError(): number { return code(1, TypeError); }
  export function stringIsNotError(): number { return code("s", Error); }
  export function arrayIsArrayAndObject(): number { return code([], Array) + code([], Object); }
  export function nonObjectPrototypeThrows(): number { return code({}, protoNotObject); }
  export function typeErrorIsError(): number { return code(new TypeError("a"), Error); }
  export function subclassIsTypeError(): number { return code(new MyTE("a"), TypeError); }
  export function nonCallableTarget(): number { return code({}, {}); }
`;

it("instanceof with a class that is a parameter answers as in Node", async () => {
  const [js2, node] = [await js2Exports(SOURCE), nodeExports(SOURCE)];
  const answers = (exports: typeof js2) => Object.keys(node).map((name) => [name, exports[name]!()]);
  expect(answers(js2)).toEqual(answers(node));
});

it.each([
  ["a parameter named like a built-in class", "function probe(v: any, Error: any) { return v instanceof Error; }"],
  [
    "a parameter named like a module variable",
    "var F: any = null; function probe(v: any, F: any) { return v instanceof F; }",
  ],
  ["a parameter that gets another value", "function probe(v: any, C: any) { C = Array; return v instanceof C; }"],
])("%s is the class that counts", async (_, probe) => {
  const source = `${probe}\nexport function run(): string { return String(probe([], Array)) + probe(new Map(), Map); }`;
  const js2 = (await js2Exports(source)).run!();
  expect(js2).toBe(nodeExports(source).run!());
});

it("a class with Symbol.hasInstance decides itself", async () => {
  const source = `
    var H: any = {}; H[Symbol.hasInstance] = function (v: any) { return v === 5; };
    function probe(v: any, C: any) { return v instanceof C; }
    export function run(): string { return String(probe(5, H)) + probe(6, H); }`;
  expect((await js2Exports(source)).run!()).toBe("truefalse");
});
