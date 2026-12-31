// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4150 __fmod integral fast path", () => {
  itAnswersAsNode([
    ["r", "export function m(a: number, b: number): number { return a % b; }", { m: [3, 3] }],
    [
      "uses positive, unknown, and negative AOT proofs to choose the emitted path",
      `export function proven(): number {
  let checksum = 0;
  for (let round = 0; round < 512; round = round + 1) {
    checksum = checksum + round % 17;
  }
  return checksum;
}
export function guarded(value: number): number { return value % 1000003; }
export function fractional(value: number): number { return value % 2.5; }
export function outside(divisor: number): number { return 1e20 % divisor; }
export function zero(value: number): number { return value % 0; }`,
      { proven: [], guarded: [3], fractional: [3], outside: [3], zero: [3] },
    ],
    [
      "keeps an exact-helper-only kill switch",
      "export function guarded(value: number): number { return value % 1000003; }",
      { guarded: [3] },
    ],
    [
      "checks magnitude before integral guards and preserves the legacy order behind its kill switch",
      `export function run(n: number): number {
  const modulus = 1000000007;
  let sum = 0;
  for (let i = 0; i < n; i = i + 1) {
    sum = (sum + 832040) % modulus;
  }
  return sum;
}`,
      { run: [3] },
    ],
    [
      "checks magnitude before integral guards and preserves the legacy order behind its kill switch (2)",
      "export function run(a: number): number { return a % 3; }",
      { run: [3] },
    ],
  ]);
});
