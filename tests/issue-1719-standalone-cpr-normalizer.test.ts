// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #1719 — a program that replaces the iterator of arrays gets its own iterator wherever an array is iterated. */
import { describe, expect, it } from "vitest";
import { compiledExports } from "./helpers/answers-as-node.js";

/** `method` of arrays yields 7, 8 and 9. The expected values are node's, whose own arrays the test must not change. */
const sourceFor = (method: string) => `
  (Array.prototype as any)${method} = function* () { yield 7; yield 8; yield 9; };

  export function declaration(): number {
    const [a, b] = [1, 2];
    return a * 100 + b;
  }

  function take([a, b]: number[]): number { return a * 100 + b; }
  export function parameter(): number { return take([1, 2]); }

  export function assignment(): number {
    let a = 0;
    let b = 0;
    [a, b] = [1, 2];
    return a * 100 + b;
  }

  export function spread(): number {
    const result = [...[1, 2]];
    return result[0] * 100 + result[1];
  }

  export function forOf(): number {
    let sum = 0;
    for (const x of [1, 2]) sum += x;
    return sum;
  }
`;

async function answers(method: string): Promise<Record<string, unknown>> {
  const { declaration, parameter, assignment, spread, forOf } = await compiledExports(sourceFor(method));
  return {
    declaration: declaration!(),
    parameter: parameter!(),
    assignment: assignment!(),
    spread: spread!(),
    forOf: forOf!(),
  };
}

describe("#1719 a replaced iterator of arrays", () => {
  it("serves every pattern, spread and loop", async () => {
    expect(await answers("[Symbol.iterator]")).toEqual({
      declaration: 708,
      parameter: 708,
      assignment: 708,
      spread: 708,
      forOf: 24,
    });
  });

  it("is not what a replaced `values` is", async () => {
    expect(await answers(".values")).toEqual({
      declaration: 102,
      parameter: 102,
      assignment: 102,
      spread: 102,
      forOf: 3,
    });
  });
});
