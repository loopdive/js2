// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3523 Algorithms legacy-body retirement", () => {
  itAnswersAsNode([
    [
      "never enters the direct function-body emitter for the five newly retired functions",
      "export function issue3523OrdinaryDirectPoisonControl(): number { return 7; }",
      { issue3523OrdinaryDirectPoisonControl: [] },
    ],
    [
      "never enters the direct module-init emitter and proves the poison with unsupported Map shapes",
      "let cache = new Map<number, number>(); export function read(): number { return cache.size; }",
      { read: [] },
    ],
    [
      "never enters the direct module-init emitter and proves the poison with unsupported Map shapes (2)",
      `const cache = new Map<number, number>();
class Box { static value = 42; }
export function read(): number { return Box.value + cache.size; }`,
      { read: [] },
    ],
    [
      "batches only maximal concat trees and preserves shared intermediates and two-part calls",
      `export function shared(a: string, b: string, c: string): string {
  const prefix = a + b;
  return prefix + c + prefix;
}
export function pair(a: string, b: string): string { return a + b; }`,
      { shared: ["abc", "abc", "abc"], pair: ["abc", "abc"] },
    ],
  ]);
});
