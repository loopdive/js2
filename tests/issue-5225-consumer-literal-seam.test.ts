// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5225: a function of another file reads the object literals that this one makes.
import { expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
export function readX(o) { return o.x; }
export function typeofX(o) { return typeof o.x; }
export function sumXY(o) { return o.x + o.y; }
export function keysOf(o) { return Object.getOwnPropertyNames(o).sort().join(","); }
export function readNested(o) { return o.inner.z; }
export function callM(o) { return o.m(); }
export function hasX(o) { return "x" in o ? 1 : 0; }
`;

const PROBES = `
export function pReadX() { return readX({ x: 7, y: 2 }); }
export function pTypeofX() { return typeofX({ x: 7, y: 2 }); }
export function pSumXY() { return sumXY({ x: 7, y: 2 }); }
export function pKeysOf() { return keysOf({ x: 7, y: 2 }); }
export function pReadNested() { return readNested({ inner: { z: 5 } }); }
export function pCallM() { return callM({ m() { return 11; } }); }
export function pHasX() { return hasX({ x: 7, y: 2 }); }
`;

const EXPECTED: Record<string, unknown> = {
  pReadX: 7,
  pTypeofX: "number",
  pSumXY: 9,
  pKeysOf: "x,y",
  pReadNested: 5,
  pCallM: 11,
  pHasX: 1,
};

it("#5225 answers as Node", async () => {
  const exports = await exportsOfTwoFiles(PROVIDER, "readX, typeofX, sumXY, keysOf, readNested, callM, hasX", PROBES);
  const answers = Object.keys(EXPECTED).map((name) => [name, exports[name]!()]);
  expect(Object.fromEntries(answers)).toEqual(EXPECTED);
});
