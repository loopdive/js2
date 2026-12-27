// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1182: for-of over a Set or Map that JavaScript passes answers what Node answers.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

interface Case {
  name: string;
  source: string;
  fn: string;
  arg: unknown;
}

const CASES: Case[] = [
  // ---- 1. Set<number> (canonical iter-host case) --------------------------
  {
    name: "Set<number>: count elements",
    source: `
      export function fn(s: Set<number>): number {
        let count = 0;
        for (const x of s) {
          count = count + 1;
        }
        return count;
      }
    `,
    fn: "fn",
    arg: new Set([1, 2, 3, 4, 5]),
  },

  // ---- 2. Set<number>: empty set -----------------------------------------
  {
    name: "Set<number>: empty set returns 0",
    source: `
      export function fn(s: Set<number>): number {
        let count = 0;
        for (const x of s) {
          count = count + 1;
        }
        return count;
      }
    `,
    fn: "fn",
    arg: new Set<number>(),
  },

  // ---- 3. Map<K,V>: count entries (each entry is a [k,v] tuple externref) -
  {
    name: "Map<string,number>: count entries",
    source: `
      export function fn(m: Map<string, number>): number {
        let count = 0;
        for (const entry of m) {
          count += 1;
        }
        return count;
      }
    `,
    fn: "fn",
    arg: new Map<string, number>([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]),
  },

  // ---- 4. Set<number> with sum-counter pattern ---------------------------
  // Mixes the iter-host loop variable (externref, unused in arithmetic)
  // with a slot-bound outer accumulator.
  {
    name: "Set<number>: incremented counter via plain assignment",
    source: `
      export function fn(s: Set<number>): number {
        let count = 0;
        for (const x of s) {
          count = count + 2;
        }
        return count;
      }
    `,
    fn: "fn",
    arg: new Set([1, 2, 3]),
  },

  // ---- 5. Map<K,V>: empty map ---------------------------------------------
  {
    name: "Map<string,number>: empty map returns 0",
    source: `
      export function fn(m: Map<string, number>): number {
        let count = 0;
        for (const entry of m) {
          count += 1;
        }
        return count;
      }
    `,
    fn: "fn",
    arg: new Map<string, number>(),
  },
];

describe("#1182: for-of over a Set or Map that JavaScript passes", () => {
  for (const tc of CASES) {
    it(tc.name, async () => {
      const { js2, node } = await bothAnswers(tc.source, tc.fn, [tc.arg]);
      expect(js2).toBe(node);
    });
  }
});
