// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1169o — `arr[i]` with any index expression answers as in node.

import { describe, it } from "vitest";
import { expectAnswerAsNode } from "./helpers/answers-as-node.js";

interface Case {
  name: string;
  source: string;
  fn: string;
  args?: number[];
}

const cases: Case[] = [
  // -----------------------------------------------------------------------
  // Numeric literal index — `arr[0]`. Most basic dynamic element access.
  // -----------------------------------------------------------------------
  {
    name: "arr[0] — numeric literal index",
    source: `
      function first(arr: number[]): number {
        return arr[0];
      }
      export function test(): number {
        return first([7, 8, 9]);
      }
    `,
    fn: "test",
  },
  // -----------------------------------------------------------------------
  // Identifier index — `arr[i]` where i is a parameter.
  // -----------------------------------------------------------------------
  {
    name: "arr[i] — identifier index",
    source: `
      function pick(arr: number[], i: number): number {
        return arr[i];
      }
      export function test(): number {
        return pick([10, 20, 30, 40], 2);
      }
    `,
    fn: "test",
  },
  // -----------------------------------------------------------------------
  // Computed index — `arr[i + 1]`. Index is a compound f64 expression.
  // -----------------------------------------------------------------------
  {
    name: "arr[i + 1] — computed index",
    source: `
      function next(arr: number[], i: number): number {
        return arr[i + 1];
      }
      export function test(): number {
        return next([100, 200, 300, 400], 1);
      }
    `,
    fn: "test",
  },
  // -----------------------------------------------------------------------
  // Slice 11 composition — bitwise op produces an f64 that becomes the
  // array index. This exercises the f64 → i32 sat-truncate path.
  // -----------------------------------------------------------------------
  {
    name: "arr[i & 0xff] — bitwise index (slice 11 + slice 12 compose)",
    source: `
      function masked(arr: number[], i: number): number {
        return arr[i & 3];
      }
      export function test(): number {
        return masked([5, 6, 7, 8, 9, 10, 11, 12], 6);
      }
    `,
    fn: "test",
  },
  // -----------------------------------------------------------------------
  // String-literal element access on an object — slice 2 path still works.
  // -----------------------------------------------------------------------
  {
    name: 'obj["field"] — slice 2 string-literal path unchanged',
    source: `
      function readField(obj: { value: number }): number {
        return obj["value"];
      }
      export function test(): number {
        return readField({ value: 42 });
      }
    `,
    fn: "test",
  },
  // -----------------------------------------------------------------------
  // Multiple element accesses in one expression — exercises the index
  // truncation pattern multiple times.
  // -----------------------------------------------------------------------
  {
    name: "arr[i] + arr[j] — multiple dynamic accesses",
    source: `
      function sum2(arr: number[], i: number, j: number): number {
        return arr[i] + arr[j];
      }
      export function test(): number {
        return sum2([1, 2, 3, 4, 5], 1, 3);
      }
    `,
    fn: "test",
  },
  {
    name: "an array literal in a local",
    source: `
      function literal(): number {
        const arr: number[] = [10, 20, 30];
        return arr[1];
      }
      export function test(): number {
        return literal();
      }
    `,
    fn: "test",
  },
];

describe("#1169o element access under a computed index", () => {
  it.each(cases)("$name", ({ source, fn, args }) => expectAnswerAsNode(source, fn, args));
});
