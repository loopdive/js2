// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9049) A key that may be a missing element, and may also be computed from one: a test that only a number passes, and
 * arithmetic that cannot make NaN, keep the arrays memory of numbers. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

const DATA = "const X = new Int32Array(8); const Y = new Int32Array(8); const F = new Float64Array(8);";
/** `m` is missing, `n` is NaN, and a store under a missing key gives `X` a property. */
const START = `for (let i = 0; i < 8; i++) { X[i] = i * 3; Y[i] = 7 - i; F[i] = i / 2; } let s = 0; let o = 8; o += 0;
  const m = Y[o]; X[m] = 100;`;

/** The arrays stay memory of numbers. */
const MEMORY: Readonly<Record<string, string>> = {
  "a loop from an element to an element": "for (let k = Y[5]; k < Y[2]; k++) { X[k] = 1; s += X[k]; } return s;",
  "a loop from no element": "for (let k = Y[o]; k < 5; k++) { X[k] = 1; s++; } return s * 1000 + X[0] + X[m];",
  "a counter that takes elements":
    "let k = 0; let next = 1; for (let i = 0; i < 9; i++) { k = X[i % 3]; if (k === 0) { k = next; next = next + 1; } X[k] = X[k] + i; } return X[1] * 100 + X[2] * 10 + X[3];",
  "an `if`": "let k = Y[3]; k = k + 1; if (k > 0) X[k] = 9; return X[5] + X[m];",
  "the right side of `&&`": "let k = Y[3]; k = k + 1; return k > 0 && X[k] > 2 ? 1 : 2;",
  "a conditional": "let k = Y[3]; k = k + 1; return (k < 7 ? X[k] : 3) + 1;",
  "a `while`": "let k = Y[o - 7]; k = k - Y[o]; while (k > 0) { s += X[k]; k = k - 1; } return s + 5;",
  "the truth of the number": "let k = Y[3]; k = k + 1; if (k) s = X[k] * 2; return s;",
  "the steps of a counter":
    "let k = Y[1]; if (k > 9) k = 0; let j = 1; j++; j += 2; j = j * 2 - 3; X[j] = 50; j = Y[o]; X[j] = 7; return X[5] * 10 + X[m];",
};

/** Whatever the arrays are, the answer is that of the JS engine. */
const EITHER: Readonly<Record<string, string>> = {
  "arithmetic with a missing element": "let k = Y[o]; k = k + 1; return X[k] > 0 ? 1 : 2;",
  "a step of a missing element": "let k = Y[o]; k++; return X[k] > 0 ? 1 : 2;",
  "a sum of a missing element": "let k = 1; k += Y[o]; return X[k] > 0 ? 1 : 2;",
  "a difference of infinities":
    "let k = Y[o]; let a = 1; let i = 0; while (i < 1100) { a = a * 2; i++; } if (s === 0) k = a - a; return X[k] > 0 ? 1 : 2;",
  "a product of infinity and zero":
    "let k = Y[o]; let a = 1; let i = 0; while (i < 1100) { a = a * 2; i++; } if (s === 0) k = a * 0; return X[k] > 0 ? 1 : 2;",
  "a remainder of infinity":
    "let k = Y[o]; let a = 1; let i = 0; while (i < 1100) { a = a * 2; i++; } if (s === 0) k = a % 3; return X[k] > 0 ? 1 : 2;",
  "a remainder by zero": "let k = Y[o]; if (s === 0) k = X[1] % 0; return X[k] > 0 ? 1 : 2;",
  "the other arm of the test": "let k = Y[o]; k = k + 1; if (k > 0) s = 1; else s = X[k] > 0 ? 3 : 4; return s;",
  "behind the test": "let k = Y[o]; k = k + 1; if (k > 0) s = 1; return X[k] > 0 ? 3 : 4;",
  "a test of a negation": "let k = Y[o]; k = k + 1; if (!(k > 0)) s = X[k] > 0 ? 3 : 4; return s;",
  "a test of one of two": "let k = Y[o]; k = k + 1; if (k > 0 || s === 0) s = X[k] > 0 ? 3 : 4; return s;",
  "a write between the test and the use":
    "let k = 1; if (k > 0) { k = F[0] / F[0]; s = X[k] > 0 ? 3 : 4; } k = Y[o]; return s * 10 + (X[k] > 0 ? 1 : 2);",
  "a write in the test":
    "let k = 1; if (k < (k = F[0] / F[0], 5)) s = X[k] > 0 ? 3 : 4; k = Y[o]; return s * 10 + (X[k] > 0 ? 1 : 2);",
  "a write in the loop before the use":
    "let k = Y[o - 8]; k = k + 0; while (k > 0) { k = F[0] / F[0]; s = X[k] > 0 ? 3 : 4; } return s;",
  "a test of another variable of the name":
    "let k = Y[o]; k = k + 1; { let k = 1; if (k > 0) s = 1; } { const j = k; let i = 3; if (i > 2) s = X[j] > 0 ? 3 : 4; } return s;",
  "a test in a `do`": "let k = Y[o]; k = k + 1; do { s = X[k] > 0 ? 3 : 4; } while (k > 0); return s;",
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
