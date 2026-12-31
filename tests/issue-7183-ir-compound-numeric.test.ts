// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7183 — `%=`, `**=` and the bitwise assignments answer as in Node in every place an assignment can stand.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

const OPERATORS = ["%", "**", "&", "|", "^", "<<", ">>", ">>>"] as const;
type Operator = (typeof OPERATORS)[number];

// ToInt32 wraps (2**32 + 5, 2**31), negative and >= 32 shift counts, a negative
// `>>>` operand, fractions, NaN / Infinity (ToInt32 → 0).
const INT32_EDGES: readonly (readonly [number, number])[] = [
  [2 ** 32 + 5, 0],
  [2 ** 31, 1],
  [-1, 31],
  [5, -1],
  [-5, 1],
  [-5, 0],
  [1, 32],
  [1, 33],
  [7.9, 1.5],
  [-7.9, 2],
  [NaN, 3],
  [Infinity, 1],
  [3, NaN],
  [-(2 ** 53), 4],
];
// Signs, fractions, a zero divisor, -0, NaN, Infinity, and operands outside the
// range of 64-bit integers.
const REMAINDER_EDGES: readonly (readonly [number, number])[] = [
  [17, 5],
  [-17, 5],
  [17, -5],
  [5.5, 2],
  [-5.5, 2],
  [7, 0],
  [0, 7],
  [-0, 7],
  [NaN, 3],
  [3, NaN],
  [Infinity, 3],
  [7, Infinity],
  [-7, -Infinity],
  [2 ** 53, 3],
  [-(2 ** 63), -1],
  [1e300, 7],
];
// The special values Number::exponentiate defines exactly, plus exactly
// representable normal results. Other results are implementation-approximated,
// and the shared `math.pow` provider rounds them exactly as the binary `**` and
// `Math.pow` do (`10 ** 308`, the subnormal `2 ** -1074`).
const POW_EDGES: readonly (readonly [number, number])[] = [
  [2, 10],
  [10, 22],
  [-3, 3],
  [2, -1],
  [NaN, 0],
  [1, NaN],
  [NaN, NaN],
  [Infinity, -1],
  [-Infinity, 3],
  [-Infinity, 2],
  [-0, -1],
  [0, -1],
  [-8, 1 / 3],
  [2, -1022],
  [-1, Infinity],
  [1, Infinity],
];

function edges(op: Operator): readonly (readonly [number, number])[] {
  if (op === "%") return REMAINDER_EDGES;
  if (op === "**") return POW_EDGES;
  return INT32_EDGES;
}

const POSITIONS = {
  statement: (op: Operator) => `let x = a; x ${op}= b; return x;`,
  loopBody: (op: Operator) => `let x = a; for (let i = 0; i < 2; i++) { x ${op}= b; } return x;`,
  forUpdate: (op: Operator) => `let x = a; for (let i = 0; i < 2; i++, x ${op}= b) {} return x;`,
  property: (op: Operator) => `const o = { v: a }; o.v ${op}= b; return o.v;`,
  element: (op: Operator) => `const xs = [a, 0]; xs[0] ${op}= b; return xs[0];`,
} as const;
type Position = keyof typeof POSITIONS;

function sourceFor(op: Operator): string {
  return Object.entries(POSITIONS)
    .map(([name, body]) => `export function ${name}(a: number, b: number): number { ${body(op)} }`)
    .join("\n");
}

function nodeResult(position: Position, op: Operator, a: number, b: number): number {
  return new Function("a", "b", POSITIONS[position](op))(a, b) as number;
}

describe("#7183 the assignments with an operator", () => {
  it.each(OPERATORS)("'%s=' answers as in Node in every position", async (op) => {
    const exports = await js2Exports(sourceFor(op));
    for (const position of Object.keys(POSITIONS) as Position[]) {
      for (const [a, b] of edges(op)) {
        expect(exports[position]!(a, b), `${position}: ${a} ${op}= ${b}`).toBe(nodeResult(position, op, a, b));
      }
    }
  });

  it("`x **= b` and `x = x ** b` give the same on a field and on a module's variable", async () => {
    const { field, get } = await js2Exports(`
      class C { v = 3; pw(b: number): number { let x = this.v; x **= b; return x; } }
      export function field(): number { return new C().pw(4); }
      let x = 3, y = 3;
      const b = 2;
      x **= b;
      y = y ** b;
      export function get(): number { return x * 100 + y; }`);
    expect(field!()).toBe(81);
    expect(get!()).toBe(909);
  });

  it("bitwise assignments one after the other wrap at 32 bits", async () => {
    const body = "let x = 7; x <<= b; x |= 1; x ^= 0x5a5a; x &= 0x7fffffff; x >>= 1; return x;";
    const { wrapped } = await js2Exports(`export function wrapped(b: number): number { ${body} }`);
    const node = new Function("b", body);
    for (const b of [0, 1, 3, 28, 31, 32, 33, -1, NaN, 2 ** 32 + 2]) expect(wrapped!(b), String(b)).toBe(node(b));
  });
});
