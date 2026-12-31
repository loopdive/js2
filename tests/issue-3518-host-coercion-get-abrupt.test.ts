// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

/** A getter of `valueOf` that throws ends the conversion: the value arrives, and `toString` is not read. */
const throwing = (thrown: string): string => `
var thrown = ${thrown};
[false, true].forEach(function (isProxy) {
  var reads = [], caught;
  var target = { get valueOf() { reads.push("valueOf"); throw thrown; }, get toString() { reads.push("toString"); return function () { return 1; }; } };
  try { Number(isProxy ? new Proxy(target, {}) : target); } catch (error) { caught = error; }
  if (caught !== thrown || reads.join() !== "valueOf") throw new Error(isProxy + " " + reads.join());
});`;

const SCRIPTS = {
  "a number from the getter": throwing("99"),
  "an object from the getter": throwing("{ original: true }"),
  "a TypeError from the getter": throwing(`new TypeError("original getter")`),
  "toString where valueOf is missing, no function or answers an object": `
[undefined, 3, function () { return {}; }].forEach(function (value) {
  var reads = [];
  var receiver = Object.assign(Object.create(null), { valueOf: value });
  Object.defineProperty(receiver, "toString", { get: function () { reads.push("toString"); return function () { return 7; }; } });
  if (Number(receiver) !== 7 || reads.join() !== "toString") throw new Error(typeof value + " " + reads.join());
});`,
  "one function for each method of a class": `
var count = 0;
class C { m() { count++; return 42; } n() { return 3; } }
var c = new C(), a = c.m, b = c.m;
if (a !== b || a === c.n || a() + count * 100 !== 142 || a() + count * 100 !== 242) throw new Error("methods");`,
  "valueOf of a literal": `if (Number({ valueOf() { return 7; } }) !== 7) throw new Error("literal");`,
};

describe("ordinary coercion of objects to numbers", () => {
  itCompletesAsNode(SCRIPTS);
});
