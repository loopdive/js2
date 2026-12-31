// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3522 closure default-parameter ownership", () => {
  itAnswersAsNode([
    [
      "source",
      `export function run(input: number): number {
  const add = (value: number = 2, bonus: number = 3): number => input + value + bonus;
  return add() + add(undefined, 4) + add(5);
}`,
      { run: [3] },
    ],
    [
      "keeps effectful defaults direct until their evaluation order is represented",
      `export function run(input: number): number {
  const next = (): number => input;
  const add = (value: number = next()): number => value + 2;
  return add();
}`,
      { run: [3] },
    ],
    [
      "resolves pure cross-parameter defaults in declaration order in the lane",
      `export function run(input: number): number {
  const add = (value: number = 2, bonus: number = value + 3): number => input + value + bonus;
  return add() + add(4) + add(undefined, 10) + add(5, 6);
}`,
      { run: [3] },
    ],
    [
      "reads a captured numeric default at call time in the lane",
      `export function run(input: number): number {
  let current = input;
  const bump = (value: number): number => {
    current += value;
    return current;
  };
  const add = (value: number = current): number => value + 1;
  return bump(2) + add() + add(10);
}`,
      { run: [3] },
    ],
  ]);
});
