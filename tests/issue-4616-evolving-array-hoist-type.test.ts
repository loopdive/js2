// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4616 evolving empty-array const: hoist and statement agree on the slot vec type", () => {
  itAnswersAsNode([
    [
      "untyped vi.fn shim shape executes without the impossible-cast trap",
      `const vi = {
  fn(implementation) {
    const callList = [];
    function spy(...args) {
      callList.push(args);
      if (typeof implementation === "function") return implementation.apply(this, args);
    }
    spy.mock = { calls: callList };
    spy.mockImplementation = function (next) { implementation = next; return spy; };
    spy.mockRestore = function () {};
    return spy;
  },
  spyOn(object, key) {
    const original = object[key];
    const spy = vi.fn(function () { return original.apply(this, arguments); });
    spy.mockRestore = function () { object[key] = original; };
    object[key] = spy;
    return spy;
  },
};
export function t1() {
  const f = vi.fn(function (x) { return x + 1; });
  return String(f(1));
}
export function t4() {
  const s = vi.spyOn(Array, "isArray").mockImplementation(function () { return true; });
  const r = Array.isArray("not-an-array");
  s.mockRestore();
  return String(r);
}`,
      { t1: [], t4: [] },
    ],
    [
      "plain function twin: nested rest fn-decl + fn-expr capture the same evolving array",
      `function viFn(implementation) {
  const callList = [];
  function spy(...args) {
    callList.push(args);
    if (typeof implementation === "function") return implementation.apply(this, args);
  }
  spy.count = function () { return callList.length; };
  return spy;
}
export function t() {
  const f = viFn(function (x) { return x * 2; });
  return String(f(3)) + "|" + String(f.count());
}`,
      { t: [] },
    ],
  ]);
});
