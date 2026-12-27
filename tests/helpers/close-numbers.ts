// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect } from "vitest";

const NUMBER = /(?<![\w.])-?(?:inf|nan|\d+(?:\.\d+)?(?:e[-+]?\d+)?)/g;

/** The numbers are as close as `torch.testing.assert_close` wants single floats, and the rest is the same. */
export function expectClose(output: string, expected: string): void {
  const numbers = (text: string) =>
    Array.from(text.matchAll(NUMBER), ([number]) => Number(number.replace("inf", "Infinity")));
  expect(output.replace(NUMBER, "#")).toBe(expected.replace(NUMBER, "#"));
  const wanted = numbers(expected);
  const far = numbers(output).flatMap((number, at) => {
    const right = wanted[at]!;
    return Object.is(number, right) || Math.abs(number - right) <= 1e-5 + 1.3e-6 * Math.abs(right)
      ? []
      : [[number, right]];
  });
  expect(far).toEqual([]);
}
