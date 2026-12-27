// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1827 — a BigInt equals a Number by exact value (§7.2.13): 9007199254740993n is not 9007199254740992, though both
// round to the same double.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

it("a BigInt equals a Number by exact value", async () => {
  const source = `
    export const equal = (b: bigint, n: number): boolean => b == n;
    export const unequal = (b: bigint, n: number): boolean => b != n;
    export const constant = (): boolean => (9007199254740993n as any) == 9007199254740992;
    export const constantEqual = (): boolean => (12n as any) == 12;
  `;
  for (const args of [
    [9007199254740993n, 9007199254740992],
    [12n, 12],
    [12n, 12.5],
  ]) {
    const { js2, node } = await allAnswers(source, ...args);
    expect(js2).toEqual(node);
  }
});
