// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1804 — array literals answer as in node: with a declared type, a spread, a hole, or elements read in a loop.
import { describe, it } from "vitest";
import { expectAnswerAsNode } from "./helpers/answers-as-node.js";

describe("#1804 — IR vec.new_fixed array-literal construction", () => {
  it("(1) number literal — element type inferred from elements", async () => {
    await expectAnswerAsNode(
      `export function sum(): number { const a = [1, 2, 3]; let t = 0; for (const x of a) { t += x; } return t; }`,
      "sum",
      [],
    );
  });

  it("(2) empty literal — element type from the declared hint", async () => {
    await expectAnswerAsNode(
      `export function emptyLen(): number { const a: number[] = []; return a.length; }`,
      "emptyLen",
      [],
    );
  });

  it("(4) f([1,2,3]) as an argument", async () => {
    await expectAnswerAsNode(
      `function f(xs: number[]): number { let t = 0; for (const x of xs) { t += x; } return t; }
       export function callArg(): number { return f([10, 20, 30]); }`,
      "callArg",
      [],
    );
  });

  it("(5) return [a, b] — element type from same-typed params, indexed read", async () => {
    await expectAnswerAsNode(
      `export function retIdx(a: number, b: number): number { const r = [a, b]; return r[0] + r[1]; }`,
      "retIdx",
      [4, 5],
    );
  });

  it("constructed vec round-trips through .length and vec.get", async () => {
    await expectAnswerAsNode(
      `export function midOfFive(): number { const a = [10, 20, 30, 40, 50]; return a[2] + a.length; }`,
      "midOfFive",
      [],
    );
  });

  it("(6a) spread literal", async () => {
    await expectAnswerAsNode(
      `export function spread(): number { const base = [1, 2]; const a = [...base, 3]; let t = 0; for (const x of a) { t += x; } return t; }`,
      "spread",
      [],
    );
  });

  it("(6b) sparse literal", async () => {
    await expectAnswerAsNode(`export function sparse(): number { const a = [1, , 3]; return a.length; }`, "sparse", []);
  });

  it("(6d) hintless empty literal", async () => {
    await expectAnswerAsNode(
      `export function hintlessEmpty(): number { const a = []; return a.length; }`,
      "hintlessEmpty",
      [],
    );
  });

  it("(6e) vec read inside a while loop", async () => {
    await expectAnswerAsNode(
      `export function whileSum(): number {
        let arr = [1, 2, 3, 4, 5];
        let sum = 0;
        let i = 0;
        while (i < arr.length) { sum += arr[i]; i++; }
        return sum;
      }`,
      "whileSum",
      [],
    );
  });

  it("(6f) vec read inside a C-style for loop", async () => {
    await expectAnswerAsNode(
      `export function forSum(): number {
        let arr = [10, 20, 30];
        let sum = 0;
        for (let i = 0; i < arr.length; i++) { sum += arr[i]; }
        return sum;
      }`,
      "forSum",
      [],
    );
  });
});
