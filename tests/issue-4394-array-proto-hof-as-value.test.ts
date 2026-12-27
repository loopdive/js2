// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #4394 — `Array.prototype.map` and the other methods that take a function, called for an object that is no array, as
 * the test262 harness does to print one:
 *
 *   compareArray.format = function (arrayLike) {
 *     return "[" + Array.prototype.map.call(arrayLike, String).join(", ") + "]";
 *   };
 */
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4394 — a method of Array.prototype for an array-like object", () => {
  itAnswersAsNode([
    [
      "map, filter, forEach and reduce",
      `const like: any = { length: 3, 0: 4, 2: 6 };
       const proto: any = Array.prototype;
       function format(this: any) { return "[" + proto.map.call(arguments, String).join(", ") + "]"; }
       export function map(): string { return proto.map.call(like, String).join(); }
       export function ofArguments(): string { return (format as any)(1, "b", null); }
       export function filter(): string { return proto.filter.call(like, (n: any) => n > 4).join(); }
       export function forEach(): string { let seen = ""; proto.forEach.call(like, (n: any, i: any) => { seen += i + ":" + n + " "; }); return seen; }
       export function reduce(): number { return proto.reduce.call(like, (a: any, b: any) => a + b); }
       export function reduceFrom(): string { return proto.reduce.call(like, (a: any, b: any) => a + b, "="); }`,
      { map: [], ofArguments: [], filter: [], forEach: [], reduce: [], reduceFrom: [] },
    ],
    [
      "null, undefined and a missing function are refused",
      `const proto: any = Array.prototype;
       export function ofNull(): any { return proto.map.call(null, String); }
       export function ofUndefined(): any { return proto.map.call(undefined, String); }
       export function filterOfNull(): any { return proto.filter.call(null, String); }
       export function withoutFunction(): any { return proto.map.call({ length: 0 }); }
       export function reduceOfNothing(): any { return proto.reduce.call({ length: 0 }, String); }`,
      { ofNull: [], ofUndefined: [], filterOfNull: [], withoutFunction: [], reduceOfNothing: [] },
    ],
  ]);
});
