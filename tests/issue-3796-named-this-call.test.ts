// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
var order = 0;
function receiver() {
  order = order * 10 + 1;
  return { value: 7 };
}
function argument(value) {
  order = order * 10 + value;
  return value;
}
function target(a, b, c, d) {
  return this.value * 1000000 + arguments.length * 100000 +
    a * 10000 + b * 1000 + c * 100 + d * 10 + order;
}
export function run() {
  return target.call(receiver(), argument(2), argument(3), argument(4), argument(5));
}
`,
  `
function recurse(depth) {
  var own = this.value;
  if (depth === 0) return own;
  var inner = recurse.call({ value: own + 1 }, depth - 1);
  return inner + this.value;
}
export function run() {
  return recurse.call({ value: 10 }, 2);
}
`,
  `
function throwFromReceiver() {
  if (this.fail) throw 7;
  return 0;
}
function outer() {
  try {
    throwFromReceiver.call({ fail: true });
  } catch (error) {
    return this.value;
  }
  return -1;
}
export function run() {
  return outer.call({ value: 42 });
}
`,
  `
function finishNodeAt(node, type, pos, loc) {
  node.type = type;
  node.end = pos;
  if (this.options.locations) node.loc.end = loc;
  if (this.options.ranges) node.range[1] = pos;
  return node;
}
function wrapper(node, type, pos, loc) {
  return finishNodeAt.call(this, node, type, pos, loc);
}
export function run() {
  var parser = { options: { locations: true, ranges: true } };
  var node = { type: 0, end: 0, loc: { end: 0 }, range: [1, 0] };
  var out = wrapper.call(parser, node, 9, 17, 23);
  return out.type * 1000000 + out.end * 10000 + out.loc.end * 100 + out.range[1];
}
`,
  `
function readsThis(value) { return this.value + value; }
function ignoresThis(value) { return value; }
var alias = readsThis;
var closure = function closure(value) { return this.value + value; };
function mutableTarget(value) {
  if (value < 0) return this.value;
  return value + 1;
}
function shadowedTarget(value) {
  return this.value + 1000;
}
var extraOrder = 0;
function extraArgument() {
  extraOrder = 5;
  return 7;
}
function overArityTarget(value) {
  if (value < 0) return this.value;
  return arguments.length * 1000 + arguments[1] * 10 + value + extraOrder;
}
export function nullReceiver() { return readsThis.call(null, 1); }
export function applyReceiver() { return readsThis.apply({ value: 2 }, [1]); }
export function aliasReceiver() { return alias.call({ value: 3 }, 1); }
export function closureReceiver() { return closure.call({ value: 4 }, 1); }
export function ignoredReceiver() { return ignoresThis.call({ value: 5 }, 1); }
export function reassignedBeforeWrite() {
  var result = mutableTarget.call({ value: 99 }, 41);
  mutableTarget = function replacement(value) { return value + 100; };
  return result;
}
export function nestedDeclaration() {
  function nestedTarget(value) {
    if (value < 0) return this.value;
    return value + 1;
  }
  return nestedTarget.call({ value: 99 }, 41);
}
export function sameNameShadow() {
  function shadowedTarget(value) {
    if (value < 0) return this.value;
    return value + 1;
  }
  shadowedTarget.call({ value: 99 }, 41);
  return 42;
}
export function overArity() {
  return overArityTarget.call({ value: 99 }, 41, extraArgument());
}
`,
  `
function target(a, b) {
  return this.base + a * 10 + b;
}
export function run() {
  return target.call({ base: 100 }, 2, 3);
}
`,
];

describe("#3796 receiver-correct stable named FunctionDeclaration.call", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith(
        { fileName: "program.mjs", allowJs: true, skipSemanticDiagnostics: true },
        source,
      );
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
