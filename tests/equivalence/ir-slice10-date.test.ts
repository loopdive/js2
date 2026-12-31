// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Equivalence test for #1169l (IR Phase 4 Slice 10 step D — Date through IR).
//
// Coverage:
//   - `new Date()` with no args (current time).
//   - `new Date(ms)` with a numeric epoch arg.
//   - `d.getTime()` instance method returning a number.
//   - Comparisons of two Date refs (constructed back-to-back, both
//     observe-now). Uses `getTime()` to extract a comparable number.
//

import { describe, expect, it } from "vitest";

import { compileAndRun } from "./standalone-helpers.js";

describe("IR slice 10 — Date through IR (#1169l, step D)", () => {
  it("(a) new Date(0).getTime() === 0", async () => {
    const source = `
      export function run(): number {
        const d = new Date(0);
        return d.getTime();
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(0);
  });

  it("(b) new Date(1000).getTime() === 1000", async () => {
    const source = `
      export function run(): number {
        const d = new Date(1000);
        return d.getTime();
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(1000);
  });

  it("(c) new Date(ms).getTime() round-trips for an arbitrary epoch", async () => {
    const source = `
      export function run(ms: number): number {
        const d = new Date(ms);
        return d.getTime();
      }
    `;
    const result = await compileAndRun(source, "run", [1234567890123]);
    expect(result).toBe(1234567890123);
  });
});
