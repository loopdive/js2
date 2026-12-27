// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3521 R2-F1 fast-lane mixed string/scalar signature admission", () => {
  itAnswersAsNode([
    ["len", "export function len(s: string): number { return s.length; }", { len: ["abc"] }],
    ["c", "export function c(s: string): number { return s.charCodeAt(0); }", { c: ["abc"] }],
    ["t", "export function t(n: number): string { return `n=${n}`; }", { t: [3] }],
    ["eq", "export function eq(a: string, b: string): boolean { return a === b; }", { eq: ["abc", "abc"] }],
    [
      "longer",
      "export function longer(s: string, n: number): boolean { return s.length > n; }",
      { longer: ["abc", 3] },
    ],
    ["bs", `export function bs(b: boolean): string { return b ? "y" : "n"; }`, { bs: [true] }],
    ["snb", "export function snb(s: string, n: number): boolean { return s.length === n; }", { snb: ["abc", 3] }],
    ["bstr", "export function bstr(b: boolean, s: string): string { return b ? s : s; }", { bstr: [true, "abc"] }],
    [
      "sum",
      "export function sum(xs: number[]): number { let t = 0; for (let i = 0; i < xs.length; i = i + 1) { t = t + xs[i]; } return t; }",
      { sum: [[1, 2, 3]] },
    ],
    [
      "range",
      "export function range(n: number): number[] { const out: number[] = []; for (let i = 0; i < n; i = i + 1) { out.push(i); } return out; }",
      { range: [3] },
    ],
    [
      "anyTrue",
      "export function anyTrue(xs: boolean[]): boolean { for (let i = 0; i < xs.length; i = i + 1) { if (xs[i]) { return true; } } return false; }",
      { anyTrue: [[false, true]] },
    ],
    [
      "joinLen",
      "export function joinLen(xs: number[], s: string): number { return xs.length + s.length; }",
      { joinLen: [[1, 2, 3], "abc"] },
    ],
    ["echo", "export function echo(value: string): string { return value; }", { echo: ["abc"] }],
    [
      "preserves scalar and string behaviour through the prepared route",
      `function len(s: string): number { return s.length; }
function c(s: string): number { return s.charCodeAt(0); }
function t(n: number): string { return \`n=\${n}\`; }
function eq(a: string, b: string): boolean { return a === b; }
function longer(s: string, n: number): boolean { return s.length > n; }
function bs(b: boolean): string { return b ? "y" : "n"; }
export function main(): number {
  let failures = 0;
  if (len("abc") !== 3) failures |= 1;
  if (c("a") !== 97) failures |= 2;
  if (t(1) !== "n=1") failures |= 4;
  if (!eq("a", "a") || eq("a", "b")) failures |= 8;
  if (!longer("abc", 2)) failures |= 16;
  if (bs(true) !== "y") failures |= 32;
  return failures;
}`,
      { main: [] },
    ],
    [
      "preserves vector behaviour through the prepared route",
      `function sum(xs: number[]): number { let t = 0; for (let i = 0; i < xs.length; i = i + 1) { t = t + xs[i]; } return t; }
function range(n: number): number[] { const out: number[] = []; for (let i = 0; i < n; i = i + 1) { out.push(i); } return out; }
function anyTrue(xs: boolean[]): boolean { for (let i = 0; i < xs.length; i = i + 1) { if (xs[i]) { return true; } } return false; }
export function main(): number { return sum(range(4)) + (anyTrue([false, true]) ? 1 : 0); }`,
      { main: [] },
    ],
    [
      "keeps a string[] signature on the direct route in fast lanes",
      `export function first(xs: string[]): string { return xs.length > 0 ? xs[0] : ""; }`,
      { first: [["a", "b"]] },
    ],
    ["async", "export async function asm(n: number): Promise<number> { return n; }", { asm: [3] }],
    [
      "default-mixed",
      `export function dm(s: string = "x", n: number = 1): number { return s.length + n; }`,
      { dm: [] },
    ],
    [
      "closes a string leaf and a scalar caller in one prepared component",
      `function len(s: string): number { return s.length; }
export function flag(b: boolean): number { return len("ab") + (b ? 1 : 0); }`,
      { flag: [true] },
    ],
  ]);
});
