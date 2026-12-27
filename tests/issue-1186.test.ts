// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1186 — `for (const c of s)` over a string answers as in node.

import { describe, it } from "vitest";
import { expectAnswerAsNode } from "./helpers/answers-as-node.js";

interface Case {
  name: string;
  source: string;
}

const CASES: Case[] = [
  // ---- 1. Canonical reproducer for the staleness bug ---------------------
  {
    name: "count 5 chars in 'hello'",
    source: `
      export function fn(): number {
        const s = "hello";
        let n = 0;
        for (const c of s) { n = n + 1; }
        return n;
      }
    `,
  },

  // ---- 2. Empty string ---------------------------------------------------
  {
    name: "empty string returns 0",
    source: `
      export function fn(): number {
        const s = "";
        let n = 0;
        for (const c of s) { n = n + 1; }
        return n;
      }
    `,
  },

  // ---- 3. Single-char ----------------------------------------------------
  {
    name: "single-char string",
    source: `
      export function fn(): number {
        const s = "z";
        let n = 0;
        for (const c of s) { n = n + 1; }
        return n;
      }
    `,
  },

  // ---- 4. Body uses .length on the loop var (exercises the c value) ------
  {
    name: "uses c.length in body",
    source: `
      export function fn(): number {
        const s = "abc";
        let n = 0;
        for (const c of s) { n = n + c.length; }
        return n;
      }
    `,
  },

  // ---- 5. BMP unicode (counts code units) --------------------------------
  {
    name: "BMP unicode 'café' (4 code units)",
    source: `
      export function fn(): number {
        const s = "café";
        let n = 0;
        for (const c of s) { n = n + 1; }
        return n;
      }
    `,
  },
];

describe("#1186 for-of over a string", () => {
  it.each(CASES)("$name", ({ source }) => expectAnswerAsNode(source, "fn"));
});
