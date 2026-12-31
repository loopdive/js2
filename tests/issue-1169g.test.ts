// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1169g: destructuring and spread arguments answer what Node answers.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

interface Case {
  name: string;
  source: string;
  fn: string;
  args: ReadonlyArray<number | boolean | string>;
  expectedValue: number;
}

const CASES: Case[] = [
  // -------------------------------------------------------------------------
  // Step A: object destructuring — shorthand, renamed, multi-field
  // -------------------------------------------------------------------------
  {
    name: "object destructuring — shorthand single field",
    source: `
      export function f(): number {
        const o = { x: 42 };
        const { x } = o;
        return x;
      }
    `,
    fn: "f",
    args: [],
    expectedValue: 42,
  },
  {
    name: "object destructuring — two fields summed",
    source: `
      export function f(): number {
        const o = { a: 5, b: 7 };
        const { a, b } = o;
        return a + b;
      }
    `,
    fn: "f",
    args: [],
    expectedValue: 12,
  },
  {
    name: "object destructuring — renamed property",
    source: `
      export function f(): number {
        const o = { a: 99, b: 1 };
        const { a: x } = o;
        return x;
      }
    `,
    fn: "f",
    args: [],
    expectedValue: 99,
  },
  {
    name: "object destructuring — mixed shorthand and renamed",
    source: `
      export function f(): number {
        const o = { foo: 10, bar: 20 };
        const { foo, bar: y } = o;
        return foo + y;
      }
    `,
    fn: "f",
    args: [],
    expectedValue: 30,
  },
  {
    name: "object destructuring — composes with slice-1 string ops",
    source: `
      export function f(): number {
        const o = { greeting: "hello" };
        const { greeting } = o;
        return greeting.length;
      }
    `,
    fn: "f",
    args: [],
    expectedValue: 5,
  },

  // -------------------------------------------------------------------------
  // Step B: array destructuring from vec
  // -------------------------------------------------------------------------
  {
    name: "array destructuring — first two elements",
    source: `
      export function f(arr: Array<number>): number {
        const [x, y] = arr;
        return x + y;
      }
    `,
    fn: "f",
    args: [],
    expectedValue: 30,
  },
  {
    name: "array destructuring — three elements",
    source: `
      export function f(arr: Array<number>): number {
        const [a, b, c] = arr;
        return a + b + c;
      }
    `,
    fn: "f",
    args: [],
    expectedValue: 6,
  },
  {
    name: "array destructuring — sparse (omitted slot)",
    source: `
      export function f(arr: Array<number>): number {
        const [a, , c] = arr;
        return a + c;
      }
    `,
    fn: "f",
    args: [],
    expectedValue: 150,
  },
  {
    name: "array destructuring — single binding",
    source: `
      export function f(arr: Array<number>): number {
        const [head] = arr;
        return head;
      }
    `,
    fn: "f",
    args: [],
    expectedValue: 42,
  },

  // -------------------------------------------------------------------------
  // Step C: spread in call args (static array literal)
  // -------------------------------------------------------------------------
  {
    name: "spread call args — single spread of literal",
    source: `
      function add3(a: number, b: number, c: number): number { return a + b + c; }
      export function f(): number { return add3(...[1, 2, 3]); }
    `,
    fn: "f",
    args: [],
    expectedValue: 6,
  },
  {
    name: "spread call args — mixed leading + spread",
    source: `
      function sum4(a: number, b: number, c: number, d: number): number {
        return a + b + c + d;
      }
      export function f(): number { return sum4(10, ...[1, 2, 3]); }
    `,
    fn: "f",
    args: [],
    expectedValue: 16,
  },
  {
    name: "spread call args — multiple spreads concatenated",
    source: `
      function add4(a: number, b: number, c: number, d: number): number {
        return a + b + c + d;
      }
      export function f(): number { return add4(...[1, 2], ...[3, 4]); }
    `,
    fn: "f",
    args: [],
    expectedValue: 10,
  },
];

// Cases that exercise vec destructuring need an actual array passed in.
// Drive them through a JS array (the host marshalling boundary handles
// the externref-to-vec coercion via the runtime's `__JsArray_to_vec_*`
// path on entry).
const ARRAY_INPUT_CASES = new Map<string, ReadonlyArray<number>>([
  ["array destructuring — first two elements", [10, 20]],
  ["array destructuring — three elements", [1, 2, 3]],
  ["array destructuring — sparse (omitted slot)", [100, 999, 50]],
  ["array destructuring — single binding", [42]],
]);

describe("#1169g — IR slice 8a destructuring + spread", () => {
  describe("answers what Node answers", () => {
    for (const tc of CASES) {
      it(tc.name, async () => {
        // The array is made inside the program: its literal is what the slice is about.
        const arrInput = ARRAY_INPUT_CASES.get(tc.name);
        let source = tc.source;
        let fnName = tc.fn;
        let callArgs: ReadonlyArray<number | boolean | string> = tc.args;
        if (arrInput) {
          const literal = `[${arrInput.join(", ")}]`;
          source = `
            ${tc.source}
            export function __driver(): number { return f(${literal}); }
          `;
          fnName = "__driver";
          callArgs = [];
        }
        const { js2, node } = await bothAnswers(source, fnName, callArgs);
        expect(js2).toBe(tc.expectedValue);
        expect(node).toBe(tc.expectedValue);
      });
    }
  });
});
