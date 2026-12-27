// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
let order = 0;
function mark(n: number): number {
  order = order * 10 + n;
  return n;
}

export function run(a: number, b: number): number {
  order = 0;
  const text = "x" + mark(a) + "-" + mark(b);
  return order * 100 + text.length;
}

export function grouped(a: number, b: number, c: number): number {
  return ("x" + (a + b) + "-" + c).length;
}

export function sliced(n: number): number {
  const base = "abcdef";
  return ("x" + base.substring(1, 3) + "-" + n).length;
}

export function longResult(a: number, b: number): number {
  return ("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789--------" + a + "-" + b).length;
}
`,
];

describe("native batched string concat", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source, 5, 2, 3);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
