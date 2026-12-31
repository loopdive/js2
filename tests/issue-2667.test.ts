// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#2667 mapped arguments non-configurable / delete", () => {
  itAnswersAsNode([
    [
      "redefining value of a non-configurable mapped index updates param + arguments",
      `function fn(a: any): any {
  Object.defineProperty(arguments, "0", { configurable: false });
  Object.defineProperty(arguments, "0", { value: 2 });
  return (a as number) * 10 + (arguments[0] as number);
}
export function test(): any { return fn(1); }`,
      { test: [] },
    ],
    [
      "nonconfigurable then value-redefine then nonwritable severs map",
      `function fn(a: any): any {
  Object.defineProperty(arguments, "0", { configurable: false });
  Object.defineProperty(arguments, "0", { value: 2 });
  Object.defineProperty(arguments, "0", { writable: false });
  a = 3;                        // map severed by writable:false
  return (a as number) * 10 + (arguments[0] as number);
}
export function test(): any { return fn(1); }`,
      { test: [] },
    ],
    [
      "value redefine after writable:false (still configurable) updates only arguments",
      `function fn(a: any): any {
  Object.defineProperty(arguments, "0", { writable: false });
  Object.defineProperty(arguments, "0", { value: 2 });
  Object.defineProperty(arguments, "0", { configurable: false });
  a = 3;                        // map severed; no reflect into arguments
  return (a as number) * 10 + (arguments[0] as number);
}
export function test(): any { return fn(1); }`,
      { test: [] },
    ],
    [
      "does not disturb the normal mapped link",
      `function fn(a: any): any { a = 5; return arguments[0]; }
export function test(): any { return fn(1); }`,
      { test: [] },
    ],
    [
      "does not disturb the normal mapped link (2)",
      `function fn(a: any): any { arguments[0] = 7; return a; }
export function test(): any { return fn(1); }`,
      { test: [] },
    ],
  ]);
});

describe("#2667 arguments of sloppy functions", () => {
  itCompletesAsNode({
    "a failed delete changes nothing": `function fn(a) {
  Object.defineProperty(arguments, "0", { configurable: false });
  var r = delete arguments[0];
  return (r ? 1000 : 0) + a * 10 + arguments[0];
}
if (fn(1) !== 11) throw new Error("" + fn(1));`,
    "a failed delete leaves the link: a store into the parameter": `function fn(a) {
  Object.defineProperty(arguments, "0", { configurable: false });
  var r = delete arguments[0];
  a = 2;
  return (r ? 1000 : 0) + arguments[0];
}
if (fn(1) !== 2) throw new Error("" + fn(1));`,
    "a failed delete leaves the link: a store into arguments": `function fn(a) {
  Object.defineProperty(arguments, "0", { configurable: false });
  var r = delete arguments[0];
  arguments[0] = 2;
  return (r ? 1000 : 0) + a;
}
if (fn(1) !== 2) throw new Error("" + fn(1));`,
    "writable: false ends the link": `function fn(a) {
  Object.defineProperty(arguments, "0", { writable: false });
  arguments[0] = 2;
  Object.defineProperty(arguments, "0", { configurable: false });
  a = 3;
  return a * 10 + arguments[0];
}
if (fn(1) !== 31) throw new Error("" + fn(1));`,
  });
});
