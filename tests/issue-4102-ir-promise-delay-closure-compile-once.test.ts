// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4102: a promise that a timer settles, from two closures inside each other.
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

const BLOCK = `(resolve) => {
    setTimeout(() => resolve(value), ms);
  }`;
const EXPRESSION = "(resolve) => setTimeout(() => resolve(value), ms)";

const rows: [title: string, executor: string, optimize: boolean][] = [
  ["with a block", BLOCK, false],
  ["with a block, optimized", BLOCK, true],
  ["with an expression", EXPRESSION, false],
];

describe("#4102 a promise that a timer settles", () => {
  it.each(rows)("%s", async (_title, executor, optimize) => {
    const { delay } = await js2Exports(
      `export function delay(ms: number, value: number): Promise<number> {
        return new Promise<number>(${executor});
      }`,
      { optimize },
    );
    const settled: unknown[] = [];
    const slow = Promise.resolve(delay!(15, 4102)).then((value) => settled.push(value));
    const fast = Promise.resolve(delay!(1, 2041)).then((value) => settled.push(value));
    await Promise.all([slow, fast]);
    expect(settled).toEqual([2041, 4102]);
  });
});
