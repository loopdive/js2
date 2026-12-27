// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#2856 number[] annotation + empty literal (A)", () => {
  itAnswersAsNode([
    [
      "bench array",
      `export function bench_array(): number {
  const arr: number[] = [];
  for (let i = 0; i < 10000; i++) arr.push(i);
  let total = 0;
  for (let i = 0; i < arr.length; i++) total = total + arr[i];
  return total;
}`,
      { bench_array: [] },
    ],
    [
      "empty literal with number[] annotation reads back pushed values",
      `export function f(): number {
         const arr: number[] = [];
         arr.push(42);
         return arr[0] * 10 + arr.length;
       }`,
      { f: [] },
    ],
    [
      "non-empty literal with number[] annotation stays claimed",
      `export function f(): number {
         const arr: number[] = [5, 6];
         return arr[0] * 10 + arr[1];
       }`,
      { f: [] },
    ],
    [
      "push in expression position returns the NEW length",
      `export function f(): number {
         const arr: number[] = [];
         arr.push(7);
         const n = arr.push(9);
         return n * 100 + arr[0] * 10 + arr[1];
       }`,
      { f: [] },
    ],
    [
      "push appends past a non-empty literal (grow-on-capacity path)",
      `export function f(): number {
         const arr: number[] = [1, 2];
         arr.push(3);
         arr.push(4);
         return arr[3] * 1000 + arr[2] * 100 + arr.length;
       }`,
      { f: [] },
    ],
    [
      "multi-arg push demotes cleanly to legacy (claim-partial residual)",
      `export function f(): number {
         const arr: number[] = [];
         arr.push(1, 2);
         return arr.length;
       }`,
      { f: [] },
    ],
    [
      "two sibling `for (let i...)` loops claim and agree with legacy",
      `export function f(): number {
         let s = 0;
         for (let i = 0; i < 5; i++) s = s + i;
         for (let i = 0; i < 3; i++) s = s * 2;
         return s;
       }`,
      { f: [] },
    ],
    [
      "shadowing a GENUINE outer local still rejects (build-side parity)",
      `export function f(): number {
         let i = 100;
         let s = 0;
         for (let i = 0; i < 3; i++) s = s + i;
         return s + i;
       }`,
      { f: [] },
    ],
  ]);
});
