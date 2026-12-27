// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1169n — bitwise operators, delete, void, %, **, ?? and instanceof.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

interface Case {
  name: string;
  source: string;
  /** Entry-point export to call. */
  fn: string;
  /** Args (numbers); empty for nullary entry points. */
  args?: number[];
  /** Expected scalar return value. */
  expected: number;
}

const cases: Case[] = [
  // -----------------------------------------------------------------------
  // Bitwise — `&` (i32.and via JS ToInt32). Compose with arithmetic so the
  // emitted body is non-trivial.
  // -----------------------------------------------------------------------
  {
    name: "bitwise & (and)",
    source: `
      function masked(x: number): number {
        return x & 7;
      }
      export function test(): number {
        return masked(13);
      }
    `,
    fn: "test",
    expected: 13 & 7, // 5
  },
  // -----------------------------------------------------------------------
  // Bitwise — `|` (or).
  // -----------------------------------------------------------------------
  {
    name: "bitwise | (or)",
    source: `
      function setBits(x: number): number {
        return x | 0x10;
      }
      export function test(): number {
        return setBits(0x05);
      }
    `,
    fn: "test",
    expected: 0x05 | 0x10, // 21
  },
  // -----------------------------------------------------------------------
  // Bitwise — `^` (xor).
  // -----------------------------------------------------------------------
  {
    name: "bitwise ^ (xor)",
    source: `
      function flip(x: number, mask: number): number {
        return x ^ mask;
      }
      export function test(): number {
        return flip(0xFF, 0x0F);
      }
    `,
    fn: "test",
    expected: 0xff ^ 0x0f, // 240
  },
  // -----------------------------------------------------------------------
  // Bitwise — `<<` (left shift).
  // -----------------------------------------------------------------------
  {
    name: "bitwise << (shl)",
    source: `
      function shift(x: number, n: number): number {
        return x << n;
      }
      export function test(): number {
        return shift(3, 4);
      }
    `,
    fn: "test",
    expected: 3 << 4, // 48
  },
  // -----------------------------------------------------------------------
  // Bitwise — `>>` (signed right shift). Negative input checks sign bit.
  // -----------------------------------------------------------------------
  {
    name: "bitwise >> (shr_s)",
    source: `
      function rs(x: number, n: number): number {
        return x >> n;
      }
      export function test(): number {
        return rs(-32, 2);
      }
    `,
    fn: "test",
    expected: -32 >> 2, // -8
  },
  // -----------------------------------------------------------------------
  // Bitwise — `>>>` (unsigned right shift). Negative input MUST become a
  // positive uint32 result.
  // -----------------------------------------------------------------------
  {
    name: "bitwise >>> (shr_u)",
    source: `
      function ru(x: number, n: number): number {
        return x >>> n;
      }
      export function test(): number {
        return ru(-1, 1);
      }
    `,
    fn: "test",
    expected: -1 >>> 1, // 2147483647
  },
  // -----------------------------------------------------------------------
  // Combined bitwise — chain multiple ops, exercise the per-function
  // shared scratch local pair.
  // -----------------------------------------------------------------------
  {
    name: "combined bitwise chain",
    source: `
      function combo(a: number, b: number, c: number): number {
        return (a & b) | (c << 2);
      }
      export function test(): number {
        return combo(0xFF, 0x0F, 0x03);
      }
    `,
    fn: "test",
    expected: (0xff & 0x0f) | (0x03 << 2), // 15 | 12 = 15 (0x0F) — wait, 12 = 0x0C; 0x0F | 0x0C = 0x0F = 15
  },
  // -----------------------------------------------------------------------
  // delete
  // -----------------------------------------------------------------------
  {
    name: "delete obj.prop",
    source: `
      function deletePropAsNumber(): number {
        const obj = { x: 7 };
        const res: boolean = delete obj.x;
        if (res) {
          return 1;
        }
        return 0;
      }
      export function test(): number {
        return deletePropAsNumber();
      }
    `,
    fn: "test",
    expected: 1,
  },
];

describe("#1169n — binary and unary operators", () => {
  for (const c of cases) {
    it(c.name, async () => {
      expect((await js2Exports(c.source))[c.fn]!(...(c.args ?? []))).toBe(c.expected);
    });
  }

  describe("void <expr> in expression-statement position", () => {
    const source = `
      function discardSideEffect(x: number): number {
        void x;
        return x + 1;
      }
      export function test(): number {
        return discardSideEffect(41);
      }
    `;

    it("compiles and runs", async () => {
      expect((await js2Exports(source)).test!()).toBe(42);
    });
  });

  describe("other operators", () => {
    const operators = [
      {
        op: "% (modulo)",
        source: `
          function mod(a: number, b: number): number { return a % b; }
          export function test(): number { return mod(17, 5); }
        `,
        expected: 17 % 5,
      },
      {
        op: "** (exponentiation)",
        source: `
          function pow(b: number, e: number): number { return b ** e; }
          export function test(): number { return pow(2, 10); }
        `,
        expected: 2 ** 10,
      },
      {
        op: "?? (nullish coalescing) with non-null lhs",
        source: `
          function or(a: number): number { const r: number = a ?? 0; return r; }
          export function test(): number { return or(7); }
        `,
        expected: 7,
      },
      {
        op: "instanceof",
        source: `
          class Foo { constructor() {} }
          function isFoo(): number {
            const x = new Foo();
            if (x instanceof Foo) return 1;
            return 0;
          }
          export function test(): number { return isFoo(); }
        `,
        expected: 1,
      },
    ];

    for (const fc of operators) {
      it(`${fc.op}`, async () => {
        expect((await js2Exports(fc.source)).test!()).toBe(fc.expected);
      });
    }
  });
});
