// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5376: getters that answer `valueOf`, `toString` or `Symbol.toPrimitive`, on an object that a field holds.
import { expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
export function num(o) { return Number(o.v); }
export function str(o) { return String(o.v); }
`;

const PROBES = `
export function rowA() { const o = { get v() { return 3 } }; return o.v; }
export function rowB() { return Number({ get valueOf() { return () => 3 } }); }
export function rowD() {
  const calls = [];
  const n = Number({ get valueOf() { calls.push("g"); return () => { calls.push("c"); return 3 } } });
  return n + ":" + calls.join(",");
}
export function fieldReadValueOf() {
  return num({ v: { get valueOf() { return () => 3 } } });
}
export function observerCallOrder() {
  const calls = [];
  const n = num({ v: { get valueOf() { calls.push("g"); return () => { calls.push("c"); return 3 } } } });
  return n + ":" + calls.join(",");
}
export function rowG() { return num({ v: { valueOf() { return 3 } } }); }
export function fieldReadToString() {
  return str({ v: { get toString() { return () => "seven" } } });
}
export function observerToStringOrder() {
  const calls = [];
  const s = str({ v: { get toString() { calls.push("g"); return () => { calls.push("c"); return "x" } } } });
  return s + ":" + calls.join(",");
}
export function fieldReadToPrimitive() {
  return num({ v: { tag: 1, get [Symbol.toPrimitive]() { return (hint) => (hint === "string" ? 99 : 7) } } });
}
export function throwingGetter() {
  try {
    num({ v: { get valueOf() { throw new RangeError("boom") } } });
    return "no-throw";
  } catch (e) {
    return (e instanceof RangeError ? "RangeError" : "other") + ":" + e.message;
  }
}
export function directToPrimitive() {
  return Number({ tag: 1, get [Symbol.toPrimitive]() { return (hint) => (hint === "string" ? 99 : 7) } });
}
export function directThrowingGetter() {
  try {
    Number({ get valueOf() { throw new RangeError("boom") } });
    return "no-throw";
  } catch (e) {
    return (e instanceof RangeError ? "RangeError" : "other") + ":" + e.message;
  }
}
export function directToStringOrder() {
  const calls = [];
  const s = String({ get toString() { calls.push("g"); return () => { calls.push("c"); return "x" } } });
  return s + ":" + calls.join(",");
}
export function methodToPrimitive() {
  return Number({ tag: 1, [Symbol.toPrimitive](hint) { return hint === "string" ? 99 : 7 } });
}
export function methodThrowingValueOf() {
  try {
    Number({ valueOf() { throw new RangeError("boom") } });
    return "no-throw";
  } catch (e) {
    return (e instanceof RangeError ? "RangeError" : "other") + ":" + e.message;
  }
}
export function getterRunsPerCoercion() {
  let n = 0;
  const o = { v: { get valueOf() { n++; return () => n } } };
  const a = num(o);
  const b = num(o);
  return a + "," + b;
}
`;

const EXPECTED: Record<string, unknown> = {
  rowA: 3,
  rowB: 3,
  rowD: "3:g,c",
  fieldReadValueOf: 3,
  observerCallOrder: "3:g,c",
  rowG: 3,
  fieldReadToString: "seven",
  getterRunsPerCoercion: "1,2",
  fieldReadToPrimitive: 7,
  directToPrimitive: 7,
  methodToPrimitive: 7, // method shorthand is correct
  throwingGetter: "RangeError:boom",
  directThrowingGetter: "RangeError:boom",
  methodThrowingValueOf: "RangeError:boom",
  observerToStringOrder: "x:g,c",
  directToStringOrder: "x:g,c",
};

it("#5376 answers as Node", async () => {
  const exports = await exportsOfTwoFiles(PROVIDER, "num, str", PROBES);
  const answers = Object.keys(EXPECTED).map((name) => [name, exports[name]!()]);
  expect(Object.fromEntries(answers)).toEqual(EXPECTED);
});
