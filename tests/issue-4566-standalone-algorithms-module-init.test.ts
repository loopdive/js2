// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4566 standalone Algorithms compile-once component", () => {
  itAnswersAsNode([
    [
      "bypasses both direct emitters and proves each poison remains live",
      "export function directPoisonControl(): number { return 7; }",
      { directPoisonControl: [] },
    ],
    [
      "bypasses both direct emitters and proves each poison remains live (2)",
      `const cache = new Map<number, number>();
class Box { static value = 42; }
export function read(): number { return Box.value + cache.size; }`,
      { read: [] },
    ],
    [
      "keeps a shared native Map adapter single-level when the raw helper has multiple source sites",
      `const cache = new Map<number, number>();
function lookup(n: number): number {
  const first = cache.get(n);
  if (first !== undefined) return first;
  const second = cache.get(n + 1);
  if (second !== undefined) return second;
  return -1;
}
export function main(): number { return lookup(1); }`,
      { main: [] },
    ],
    [
      "keeps a nine-operand native concat tree pairwise instead of requesting an unsupported helper",
      `export function joinNine(
  a: string, b: string, c: string, d: string, e: string,
  f: string, g: string, h: string, i: string
): string {
  return a + b + c + d + e + f + g + h + i;
}`,
      { joinNine: ["abc", "abc", "abc", "abc", "abc", "abc", "abc", "abc", "abc"] },
    ],
    [
      "remaps the native Map carrier through unrelated type churn",
      `function dead(): number {
  class Temp { value: number = 1; }
  return new Temp().value;
}
const cache = new Map<number, number>();
function fibMemo(n: number): number {
  if (n < 2) return n;
  const hit = cache.get(n);
  if (hit !== undefined) return hit;
  const value = fibMemo(n - 1) + fibMemo(n - 2);
  cache.set(n, value);
  return value;
}
export function main(): number { return fibMemo(10); }`,
      { main: [] },
    ],
    [
      "initializes one persistent native Map whose mutations survive export calls",
      `const cache = new Map<number, number>();
export function touch(): number {
  const cached = cache.get(1);
  if (cached !== undefined) return cached + 1;
  cache.set(1, 1);
  return 0;
}`,
      { touch: [] },
    ],
    [
      "fills the early deferred callable with one direct body after a prepared withdrawal",
      `const value: number = 7;
export function read(): number { return value; }`,
      { read: [] },
    ],
  ]);
});
