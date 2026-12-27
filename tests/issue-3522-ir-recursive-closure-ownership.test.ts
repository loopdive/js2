// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3522 recursive closure ownership", () => {
  itAnswersAsNode([
    [
      "source",
      `export function run(input: number): number {
  const factorial = function recur(value: number): number {
    if (value <= 1) return 1;
    return value * recur(value - 1);
  };
  return factorial(input);
}`,
      { run: [3] },
    ],
    [
      "captured",
      `export function run(input: number): number {
  const scale = 2;
  const factorial = function recur(value: number): number {
    if (value <= 1) return 1;
    return scale * value * recur(value - 1);
  };
  return factorial(input);
}`,
      { run: [3] },
    ],
  ]);
});
