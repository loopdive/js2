// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #745 — variables, parameters and results whose type is a union of primitive types keep the type of the value they hold.
import { expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

it.each([
  [
    "number or string, narrowed after a write of the other type",
    `export function test(): number {
  let x: number | string = 5;
  let sum = 0;
  for (let i = 0; i < 3; i++) {
    if (i === 2) x = "done";
    if (typeof x === "number") sum += x + 1;
  }
  return sum === 12 ? 1 : 0;
}`,
  ],
  [
    "string|number local: narrowed .length read",
    `export function test(): number {
  let x: string | number = "hi";
  if (typeof x === "string") return x.length === 2 ? 1 : 0;
  return 0;
}`,
  ],
  [
    "number|string|undefined local: undefined round-trip + narrowing",
    `export function test(): number {
  let x: number | string | undefined = undefined;
  let n = 0;
  if (x === undefined) n += 1;
  x = 3;
  if (typeof x === "number") n += x;
  x = "s";
  if (x !== undefined) n += 10;
  return n === 14 ? 1 : 0;
}`,
  ],
  [
    "narrowed union local vs string literal",
    `export function test(): number {
  let x: number | string = 5; x = "done"; return x === "done" ? 1 : 0;
}`,
  ],
  [
    "UN-narrowed union local vs string / number literals",
    `export function test(): number {
  let x: number | string = 5;
  for (let i = 0; i < 2; i++) if (i === 1) x = "done";
  let n = 0;
  if (x === "done") n += 1;
  if (x !== 5) n += 2;
  return n === 3 ? 1 : 0;
}`,
  ],
  [
    "union local vs union local",
    `export function test(): number {
  let x: number | string = 5; let y: number | string = 5;
  let n = x === y ? 1 : 0;
  if (1) { x = "k"; y = "k"; }
  return n + (x === y ? 1 : 0) === 2 ? 1 : 0;
}`,
  ],
  [
    "boolean|string union vs true",
    `export function test(): number {
  let x: boolean | string = true; let n = 0;
  if (x === true) n += 1;
  x = "y";
  if (x === "y") n += 2;
  return n === 3 ? 1 : 0;
}`,
  ],
  [
    "empty string falsy, non-empty truthy, 0 falsy",
    `export function test(): number {
  let x: number | string = 0; let n = 0;
  if (x) n += 1;
  x = "a";
  if (x) n += 2;
  x = "";
  if (x) n += 4;
  return n === 2 ? 1 : 0;
}`,
  ],
  [
    "union local on both narrowing shapes",
    `export function test(): number {
  let x: number | string = 1;
  let s = "" + x;
  x = "b";
  s = s + x;
  return s === "1b" ? 1 : 0;
}`,
  ],
  [
    "nullish comparisons keep working",
    `export function test(): number {
  let x: number | string | undefined = undefined; let n = 0;
  if (x === undefined) n += 1;
  x = 3;
  if (typeof x === "number") n += x;
  x = "s";
  if (x !== undefined) n += 10;
  return n === 14 ? 1 : 0;
}`,
  ],
  [
    "union PARAM: typeof-dispatch + as-cast string member read across two call sites",
    `function f(v: number | string): number { return typeof v === "number" ? v * 2 : (v as string).length; }
export function test(): number { let x: number | string = 21; const a = f(x); x = "abc"; const b = f(x); return a === 42 && b === 3 ? 1 : 0; }`,
  ],
  [
    "union RETURN: mixed-kind ternary keeps honest runtime tags",
    `function g(k: number): number | string { return k > 0 ? 7 : "neg"; }
export function test(): number { const a = g(1); const b = g(-1); return (typeof a === "number" && a === 7 && b === "neg") ? 1 : 0; }`,
  ],
  [
    "union \u2192 any assignment: typeof survives the boundary",
    `export function test(): number {
  let x: number | string = 9; let y: any = x; x = "z"; let w: any = x;
  return (typeof y === "number" && typeof w === "string") ? 1 : 0;
}`,
  ],
  [
    "boolean|string union param round-trip",
    `function h(v: boolean | string): number { return v === true ? 1 : (v === "b" ? 2 : 0); }
export function test(): number { let x: boolean | string = true; const a = h(x); x = "b"; const b = h(x); return a === 1 && b === 2 ? 1 : 0; }`,
  ],
])("%s", async (_, source) => {
  // Each program answers 1 in Node.
  expect((await js2Exports(source)).test!()).toBe(1);
});
