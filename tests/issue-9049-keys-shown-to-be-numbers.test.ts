// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9049) A key that may be a missing element, and may also be computed from one: a test that only a number passes, and
 * arithmetic that cannot make NaN, keep the arrays memory of numbers. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

const DATA =
  "const X = new Int32Array(8); const Y = new Int32Array(8); const F = new Float64Array(8); const T = [0.5, 1, 2]; const I = [1e999, -1e999];";
/** `m` is missing, and a store under a missing key gives `X` a property. */
const START = `for (let i = 0; i < 8; i++) { X[i] = i * 3; Y[i] = 7 - i; F[i] = i / 2; } let s = 0; let o = 8; o += 0;
  const m = Y[o]; X[m] = 100;`;
/** `k` is `value`; as far as the compiler knows, it may be a missing element, or NaN. */
const either = (value: string): string => `let k = F[0] / F[0]; if (s === 0) k = Y[o]; if (s === 0) k = ${value};`;
const MISSING = either("Y[o]");
const NAN = either("F[0] / F[0]");
const FOUND = "X[k] > 0 ? 3 : 4";
/** `a` is infinite. */
const INFINITE = "let a = 1; let i = 0; while (i < 1100) { a = a * 2; i++; }";

/** The arrays stay memory of numbers. */
const MEMORY: Readonly<Record<string, string>> = {
  "a loop from an element to an element": "for (let k = Y[o - 3]; k < Y[2]; k++) { X[k] = 1; s += X[k]; } return s;",
  "a loop from no element": "for (let k = Y[o]; k < 5; k++) { X[k] = 1; s++; } return s * 1000 + X[0] + X[m];",
  "a counter beside elements":
    "let k = 0; let next = 1; for (let i = 0; i < 9; i++) { k = Y[i]; if (k === 0) { k = next; next = next + 1; } X[k] = X[k] + i; } return X[1] * 100 + X[2] * 10 + X[3];",
  "an `if`": `${either("Y[2]")} if (k > 0) X[k] = 9; return X[5] + X[m];`,
  "an `if` that fails": `${NAN} if (k > 0) X[k] = 9; return X[5] + X[m];`,
  "the right side of `&&`": `${either("Y[2]")} return k > 0 && X[k] > 2 ? 1 : 2;`,
  "a conjunction of tests": `${either("Y[2]")} if (s === 0 && 9 >= k) s = X[k] + 1; return s;`,
  "a conditional": `${either("Y[2]")} return (k < 7 ? X[k] : 3) + 1;`,
  "a `while`": `${either("Y[2]")} while (k > 0) { s += X[k]; k = k - 1; } return s + 5;`,
  "the truth of the number": `${either("Y[2]")} if (k) s = X[k] * 2; return s;`,
  "sums, products and steps":
    "let k = Y[o]; X[k] = 7; let j = 1; j++; j += 2; j = j * 2 - 3; j = -j; k = -j; X[k] = 50; if (s > 0) k = Y[o]; return X[k] * 10 + X[m];",
  "a fraction": "let k = Y[o]; if (s === 0) k = Y[1] * 0.5; X[k] = 50; return X[3] * 10 + X[m];",
  "a sum with a table": "let k = Y[o]; if (s === 0) k = T[1] + T[2]; X[k] = 50; return X[3] * 10 + X[m];",
};

/** Whatever the arrays are, the answer is that of the JS engine. */
const EITHER: Readonly<Record<string, string>> = {
  "arithmetic with a missing element": `let k = Y[o]; if (s === 0) k = k + 1; return ${FOUND};`,
  "a step of a missing element": `let k = Y[o]; if (s === 0) k++; return ${FOUND};`,
  "a sum of a missing element": `let k = Y[o]; if (s === 0) { k = 1; k += Y[o]; } return ${FOUND};`,
  "a missing element, negated": `let k = Y[o]; if (s === 0) k = -Y[o]; return ${FOUND};`,
  "a difference of infinities": `${INFINITE} let k = Y[o]; if (s === 0) k = a - a; return ${FOUND};`,
  "a product of infinity and zero": `${INFINITE} let k = Y[o]; if (s === 0) k = a * 0; return ${FOUND};`,
  "a remainder of infinity": `${INFINITE} let k = Y[o]; if (s === 0) k = a % 3; return ${FOUND};`,
  "a remainder by zero": `let k = Y[o]; if (s === 0) k = Y[1] % 0; return ${FOUND};`,
  "a difference of infinities in a table": `let k = Y[o]; if (s === 0) k = I[0] - I[0]; return ${FOUND};`,
  "a sum of infinities in a table": `let k = Y[o]; if (s === 0) k = I[0] + I[1]; return ${FOUND};`,
  "a product of an infinity in a table": `let k = Y[o]; if (s === 0) k = I[0] * Y[7]; return ${FOUND};`,
  "an infinite literal": `let k = Y[o]; if (s === 0) k = 1e999 - 1e999; return ${FOUND};`,
  "the other arm of the test": `${MISSING} if (k > 0) s = 1; else s = ${FOUND}; return s;`,
  "behind the test": `${MISSING} if (k > 0) s = 1; return ${FOUND};`,
  "a test of a negation": `${MISSING} if (!(k > 0)) s = ${FOUND}; return s;`,
  "a test of one of two": `${MISSING} if (k > 0 || s === 0) s = ${FOUND}; return s;`,
  "a write between the test and the use": `${either("1")} if (k > 0) { k = Y[o]; s = ${FOUND}; } return s;`,
  "a write in the test": `${either("1")} if (k < (k = Y[o], 5)) s = ${FOUND}; return s;`,
  "a write in the loop before the use": `${either("1")} while (k > 0) { k = Y[o]; s = ${FOUND}; } return s;`,
  "a test of another variable of the name": `${MISSING} { const j = k; { let k = 1; if (k > 0) s = X[j] > 0 ? 3 : 4; } } return s;`,
  "a loop with a test of something else": `${MISSING} while (s === 0) s = ${FOUND}; return s;`,
  "a test in a `do`": `${MISSING} do { s = ${FOUND}; } while (k > 0); return s;`,
};

describe.each(["wasmgc", "linear"] as const)("keys shown to be numbers on %s", (backend) => {
  const compare = async (body: string) => {
    const source = numberProgramSource([DATA, `${START} ${body}`]);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };
  it.each(Object.entries(MEMORY))("%s", async (_name, body) => {
    expect((await compare(body)).realm).toBe(false);
  });
  it.each(Object.entries(EITHER))("%s", async (_name, body) => void (await compare(body)));
});
