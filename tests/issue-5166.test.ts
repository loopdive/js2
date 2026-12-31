// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5166 — arrays of arrays with a declared type: loops, reads past the end, and destructuring in the head of a `for-of`
// loop. Every answer is Node's.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

interface Program {
  readonly name: string;
  readonly src: string;
}

/** `main` answers what it answers in Node; a boolean leaves the program as 0 or 1. */
async function answersAsNode({ src }: Program): Promise<void> {
  const { js2, node } = await bothAnswers(src, "main");
  expect(js2).toStrictEqual(typeof node === "boolean" ? Number(node) : node);
}

const NESTED: Program[] = [
  {
    name: "for-of rows, summing inner lengths",
    src: `function f(m: number[][]): number { let n = 0; for (const row of m) { n = n + row.length; } return n; }
          export function main(): number { return f([[1, 2], [3, 4, 5]]); }`,
  },
  {
    name: "m[0][1]",
    src: `function f(m: number[][]): number { return m[0][1]; }
          export function main(): number { return f([[1, 2], [3, 4]]); }`,
  },
  {
    name: "nested for-of over both levels",
    src: `function f(m: number[][]): number { let s = 0; for (const r of m) { for (const v of r) { s = s + v; } } return s; }
          export function main(): number { return f([[1, 2], [3], [4, 5, 6]]); }`,
  },
  {
    name: "depth-3 m[0][1][0]",
    src: `function f(m: number[][][]): number { return m[0][1][0]; }
          export function main(): number { return f([[[1], [9]]]); }`,
  },
  {
    name: "return position, then index the result",
    src: `function f(m: number[][]): number[][] { return m; }
          export function main(): number { return f([[7, 8]])[0][1]; }`,
  },
  {
    name: "a function that returns its parameter, and its caller",
    src: `function f(m: number[][]): number[][] { return m; }
          export function g(m: number[][]): number { return f(m)[0][0]; }
          export function main(): number { return g([[5]]); }`,
  },
  {
    name: "index loop over both levels",
    src: `function f(m: number[][]): number {
            let s = 0;
            for (let i = 0; i < m.length; i = i + 1) { for (let j = 0; j < m[i].length; j = j + 1) { s = s + m[i][j]; } }
            return s;
          }
          export function main(): number { return f([[1, 2], [3, 4, 5]]); }`,
  },
  {
    name: "string[][] two-level concat",
    src: `function f(m: string[][]): string { let s = ""; for (const r of m) { for (const c of r) { s = s + c; } } return s; }
          export function main(): string { return f([["a", "b"], ["c"], ["d", "e"]]); }`,
  },
  {
    name: "string[][] indexed leaf",
    src: `function f(m: string[][]): string { return m[1][0]; }
          export function main(): string { return f([["a"], ["c", "d"]]); }`,
  },
  {
    name: "Uint8Array[] inner length",
    src: `function f(m: Uint8Array[]): number { let n = 0; for (const r of m) { n = n + r.length; } return n; }
          export function main(): number { const a = new Uint8Array(2); const b = new Uint8Array(3); return f([a, b]); }`,
  },
  // --- out-of-bounds (S2) ---------------------------------------------------
  {
    name: "OOB leaf read m[0][9] is undefined",
    src: `function f(m: number[][]): number { return m[0][9]; }
          export function main(): string { return typeof f([[1, 2]]); }`,
  },
  {
    name: "the same, compared with itself inside the function",
    src: `function f(m: number[][]): boolean { const v = m[0][9]; return v !== v; }
          export function main(): boolean { return f([[1, 2]]); }`,
  },
  {
    name: "OOB ROW read m[5] compared loosely",
    src: `function f(m: number[][]): boolean { return m[5] == null; }
          export function main(): boolean { return f([[1]]); }`,
  },
  {
    name: "an empty inner row contributes nothing",
    src: `function f(m: number[][]): number { let n = 0; for (const r of m) { n = n + r.length; } return n; }
          export function main(): number { return f([[1, 2], [], [3]]); }`,
  },
];

const HEADS: Program[] = [
  {
    name: "[a, b] binds both leaves per iteration",
    src: `function f(m: number[][]): number { let s = 0; for (const [a, b] of m) { s = s + a * 10 + b; } return s; }
            export function main(): number { return f([[1, 2], [3, 4], [5, 6]]); }`,
  },
  {
    name: "[, b] skips index 0",
    src: `function f(m: number[][]): number { let s = 0; for (const [, b] of m) { s = s + b; } return s; }
            export function main(): number { return f([[1, 2], [3, 4]]); }`,
  },
  {
    name: "a let head is assignable inside the body (leaves are SLOTS)",
    src: `function f(m: number[][]): number { let s = 0; for (let [a, b] of m) { a = a + 1; s = s + a * 10 + b; } return s; }
            export function main(): number { return f([[1, 2], [3, 4]]); }`,
  },
  {
    name: "break and continue in a pattern-head body",
    src: `function f(m: number[][]): number {
              let s = 0;
              for (const [a, b] of m) { if (a === 9) { break; } if (a === 0) { continue; } s = s + a * b; }
              return s;
            }
            export function main(): number { return f([[0, 5], [2, 3], [9, 0], [4, 4]]); }`,
  },
  {
    name: "boolean[][] leaves",
    src: `function f(m: boolean[][]): number { let n = 0; for (const [a, b] of m) { if (a) { n = n + 1; } if (b) { n = n + 10; } } return n; }
            export function main(): number { return f([[true, false], [true, true]]); }`,
  },
  {
    name: "an empty iterable runs the body zero times",
    src: `function f(m: number[][]): number { let s = 0; for (const [a, b] of m) { s = s + a + b; } return s; }
            export function main(): number { return f([]); }`,
  },
  {
    name: "a SHORT row: the missing element is undefined",
    src: `function f(m: number[][]): number { let s = 0; for (const [a, b] of m) { s = s + b; } return s; }
            export function main(): number { return f([[1], [2, 3]]); }`,
  },
  {
    name: "a default in the head ([a = 1])",
    src: `function f(m: number[][]): number { let s = 0; for (const [a = 1] of m) { s = s + a; } return s; }
            export function main(): number { return f([[5], [6]]); }`,
  },
  {
    name: "a rest element ([a, ...r])",
    src: `function f(m: number[][]): number { let s = 0; for (const [a, ...r] of m) { s = s + a + r.length; } return s; }
            export function main(): number { return f([[1, 2, 3]]); }`,
  },
  {
    name: "a string row leaf",
    src: `function f(m: string[][]): number { let n = 0; for (const [a, b] of m) { n = n + 1; } return n; }
            export function main(): number { return f([["x", "y"], ["z", "w"]]); }`,
  },
];

describe("#5166 — arrays of arrays", () => {
  it.each(NESTED)("$name", answersAsNode);

  it("several functions share one kind of nested array", () =>
    answersAsNode({
      name: "shared",
      src: `
      function a(m: number[][]): number { return m[0][0]; }
      function b(m: number[][]): number[][] { return m; }
      function c(m: Array<Array<number>>): number { return m[0][1]; }
      function d(m: number[][]): number { let s = 0; for (const r of m) { s = s + r.length; } return s; }
      function e(m: number[][][]): number { return m[0][0][0]; }
      export function main(): number {
        const m: number[][] = [[1, 2], [3, 4]];
        return a(m) + b(m)[1][0] + c(m) + d(m) + e([[[10]]]);
      }`,
    }));

  it("flatMap removes one level only", () =>
    answersAsNode({
      name: "flatMap",
      src: `export function main(): string {
        const r = [1, 2, 3].flatMap(e => [[e * 2]]);
        return "" + r[0][0] + r[1][0] + r[2][0];
      }`,
    }));
});

describe("#5166 — an array pattern in the head of a for-of loop", () => {
  it.each(HEADS)("$name", answersAsNode);
});
