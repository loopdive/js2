// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4486: functions over arrays of arrays of strings answer what Node answers.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

const runMain = async (source: string): Promise<unknown> => (await js2Exports(source)).main!();

describe("#4486 arrays of arrays", () => {
  it("counts rows", async () => {
    expect(
      await runMain(`
        function f(rows: string[][]): number { let n = 0; for (const r of rows) { n = n + 1; } return n; }
        export function main(): number {
          const rows: string[][] = [["a", "b"], ["c"], ["d", "e", "f"]];
          return f(rows);
        }
      `),
    ).toBe(3);
  });

  it("sums inner lengths", async () => {
    expect(
      await runMain(`
        function f(rows: string[][]): number { let n = 0; for (const r of rows) { n = n + r.length; } return n; }
        export function main(): number {
          const rows: string[][] = [["a", "b"], ["c"], ["d", "e", "f"]];
          return f(rows);
        }
      `),
    ).toBe(6);
  });

  it("walks both levels and concatenates", async () => {
    expect(
      await runMain(`
        function f(rows: string[][]): string {
          let s = "";
          for (const r of rows) { for (const c of r) { s = s + c; } }
          return s;
        }
        export function main(): string {
          const rows: string[][] = [["a", "b"], ["c"], ["d", "e"]];
          return f(rows);
        }
      `),
    ).toBe("abcde");
  });

  it("reads through the nested vec by index", async () => {
    expect(
      await runMain(`
        function f(rows: string[][]): string { return rows[1][0]; }
        export function main(): string {
          const rows: string[][] = [["a", "b"], ["c", "d"]];
          return f(rows);
        }
      `),
    ).toBe("c");
  });

  it("handles an empty outer array", async () => {
    expect(
      await runMain(`
        function f(rows: string[][]): number { let n = 0; for (const r of rows) { n = n + 1; } return n; }
        export function main(): number {
          const rows: string[][] = [];
          return f(rows);
        }
      `),
    ).toBe(0);
  });
});
