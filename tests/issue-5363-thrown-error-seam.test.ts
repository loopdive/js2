// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5363: an error that a function of another file throws keeps its constructor.
import { expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
export function boom(k) {
  if (k === 1) throw new RangeError("range-x");
  if (k === 2) throw new TypeError("type-x");
  if (k === 3) throw "bare-string";
  return 0;
}
export function deep(k) { return inner(k); }
function inner(k) { if (k === 1) throw new RangeError("deep-x"); return 0; }
`;

const PROBES = `
function assertThrows(expected, fn) {
  try {
    fn();
  } catch (thrown) {
    if (typeof thrown !== "object" || thrown === null) return "not-object:" + typeof thrown;
    if (thrown.constructor !== expected) {
      return "ctor-mismatch:" + String(thrown.constructor && thrown.constructor.name);
    }
    return "PASS";
  }
  return "no-throw";
}
export function throwsRange() { return assertThrows(RangeError, function () { boom(1); }); }
export function throwsType() { return assertThrows(TypeError, function () { boom(2); }); }
export function throwsDeep() { return assertThrows(RangeError, function () { deep(1); }); }
export function throwsWrongCtor() { return assertThrows(TypeError, function () { boom(1); }); }
export function throwsBareString() { return assertThrows(RangeError, function () { boom(3); }); }
export function uncaught() { boom(1); return 0; }
`;

const EXPECTED: Record<string, unknown> = {
  throwsRange: "PASS",
  throwsType: "PASS",
  throwsDeep: "PASS",
  throwsWrongCtor: "ctor-mismatch:RangeError",
  throwsBareString: "not-object:string",
};

it("#5363 answers as Node", async () => {
  const exports = await exportsOfTwoFiles(PROVIDER, "boom, deep", PROBES);
  const answers = Object.keys(EXPECTED).map((name) => [name, exports[name]!()]);
  expect(Object.fromEntries(answers)).toEqual(EXPECTED);
});

it("#5363 the caller outside sees the same error", async () => {
  const exports = await exportsOfTwoFiles(PROVIDER, "boom, deep", PROBES);
  expect(() => exports.uncaught!()).toThrow(RangeError);
});
