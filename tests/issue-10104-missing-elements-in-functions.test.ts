// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10104) An element that may be missing is passed to a function that compares it, keeps it in a variable or answers
 * it. The parameter is a number as long as nothing tells the missing element from NaN. Every program reads in front of
 * the arrays and behind them, and runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const DATA =
  "const A = new Int32Array(4), B = new Uint8Array(4), F = new Float64Array(4); A[1] = 3; B[1] = 3; B[2] = 1; F[1] = 3; F[2] = NaN;\n";
/** `functions`, and the digest of `answer`, a number, for all pairs of elements `A[i]` and `B[j]`. */
const digest = (functions: string, answer: string): NumberProgram => [
  DATA + functions,
  `let h = 7; for (let i = -1; i < 6; i++) for (let j = -1; j < 6; j++) h = (h * 31 + ${answer}) | 0; return h;`,
];
const PICK = "function pick(m, a, b) { let v = 0; if (m == 1) v = a; else if (m == 2) v = b; return v; }";

/** The program needs no general objects. */
const NUMBERS: Readonly<Record<string, NumberProgram>> = {
  "two parameters that differ": digest("function f(a, b) { return a !== b ? 1 : 2; }", "f(A[i], B[j])"),
  "two parameters that are loosely equal": digest("function f(a, b) { return a == b ? 1 : 2; }", "f(A[i], B[j])"),
  "an order by two keys": digest(
    "function f(a, b, c, d) { if (a !== b) return a < b ? 1 : 2; return c < d ? 3 : 4; }",
    "f(A[i], B[j], A[j], B[i])",
  ),
  "a parameter and itself": digest("function f(a) { return a === a ? 1 : 2; }", "f(A[i])"),
  "a parameter and an element": digest("function f(a, j) { const b = B[j]; return a !== b ? 1 : 2; }", "f(A[i], j)"),
  "a parameter that also gets a computed number, and one that is never missing": digest(
    "function f(a, b) { return a === b ? 1 : 2; }",
    "f(A[i], j) + f(A[i] + 1, j)",
  ),
  "parameters handed on to a comparison": digest(
    "function ne(a, b) { return a !== b ? 1 : 2; } function f(a, b) { return ne(a, b) + ne(b, 3); }",
    "f(A[i], B[j])",
  ),
  "a variable that takes one of two parameters": digest(PICK, "(pick(i, A[i], B[j]) + 1)"),
  "two constants that take parameters": digest(
    "function f(a, b) { const v = a, w = b; return v !== w ? 1 : 2; }",
    "f(A[i], B[j])",
  ),
  "a parameter answered by a recursive function": digest(
    "function f(a, n) { return n === 0 ? a | 0 : f(a, n - 1); } function g(a, n) { if (n === 0) return a; return g(a, n - 1); }",
    "(f(A[i], 2) + (g(B[j], 2) | 0))",
  ),
  "an answer that is thrown away": digest(
    "function f(a) { A[0] += a; return a; } function g(a) { f(a); return A[0]; }",
    "g(B[j])",
  ),
};

/** Something tells the missing element from NaN. */
const VALUES: Readonly<Record<string, NumberProgram>> = {
  "NaN and a missing element": digest(
    "function f(a, b) { return a === b ? 1 : 2; }",
    "f(A[i], F[j]) * 3 + f(F[i], F[j])",
  ),
  "a computed NaN and a missing element": digest("function f(a, b) { return a === b ? 1 : 2; }", "f(A[i] + 1, B[j])"),
  "NaN and itself": digest("function f(a) { return a === a ? 1 : 2; }", "f(F[i])"),
  "a parameter that is written": digest(
    "function f(a, b) { if (b > 1) a = NaN; return a === b ? 1 : 2; }",
    "f(A[i], B[j])",
  ),
  "a variable compared with `undefined`": digest(
    "function f(a) { const v = a; return v === undefined ? 1 : 2; }",
    "f(A[i])",
  ),
  "a variable that also gets NaN": digest(
    "function f(a, b) { let v = a; if (b > 0) v = NaN; return v === b ? 1 : 2; }",
    "f(A[i], B[j])",
  ),
  "a variable that gets the element after a test": digest(
    "function f(a) { let v = 1, n = 0; for (let k = 0; k < 2; k++) if (v < 2) { v = a; if (v === undefined) n++; } return n; }",
    "f(A[i])",
  ),
  "a variable that a closure reads": digest(
    "function f(a) { const v = a; const isMissing = () => v === undefined; return isMissing() ? 1 : 2; }",
    "f(A[i])",
  ),
  "an answer compared with `undefined`": digest(PICK, "(pick(i, A[i], B[j]) === undefined ? 1 : 2)"),
  "an answer whose type is asked": digest("function f(a) { return a; }", "(typeof f(A[i]) === 'number' ? 1 : 2)"),
};

describe.each(["wasmgc", "linear"] as const)("missing elements in functions on %s", (backend) => {
  const run = async (program: NumberProgram) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };
  it.each(Object.entries(NUMBERS))("%s", async (_name, program) => {
    expect((await run(program)).realm).toBe(false);
  });
  it.each(Object.entries(VALUES))("%s", async (_name, program) => void (await run(program)));
});
