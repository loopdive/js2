// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9268) A parameter that holds numbers takes a number made of an element as a variable does. Each program runs
 * compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

/** `Y[o]` is missing. */
const DATA = `const X = new Int32Array(8); const Y = new Int32Array(8); let o = 8;
  function start() { for (let i = 0; i < 8; i++) { X[i] = i * 3 + 1; Y[i] = 7 - i; } }`;

type Program = readonly [helpers: string, body: string];

/** The arrays stay memory of numbers. */
const MEMORY: Readonly<Record<string, Program>> = {
  "a sum": ["function f(a) { a = Y[a] + 1; return a; }", "return f(2) * 10 + (f(o) | 0);"],
  "a sum with the element on the right": [
    "function f(a) { a = 1 + Y[a]; return a; }",
    "return f(2) * 10 + (f(o) | 0);",
  ],
  "a sum by way of a constant": [
    "function f(a) { const n = Y[a] + 1; a = n; return a; }",
    "return f(2) * 10 + (f(o) | 0);",
  ],
  "a compound assignment": ["function f(a) { a += Y[a]; return a; }", "return f(2) * 10 + (f(o) | 0);"],
  "another parameter": ["function f(a, b) { b = Y[a] + b; return b; }", "return f(2, 3) * 10 + (f(o, 3) | 0);"],
  "a store in a loop": [
    "function f(a, n) { for (let i = 0; i < n; i++) a = X[a & 7] + a; return a; }",
    "return f(1, 5);",
  ],
  "an assignment that is a value": [
    "function f(a, b) { return (b = Y[a] + 1) * 2 + b; }",
    "return f(2, 3) * 10 + (f(o, 3) | 0);",
  ],
  "an element or a number": ["function f(a, b) { a = b ? Y[a] + 1 : 4; return a; }", "return f(2, 1) * 10 + f(o, 0);"],
  "a store from a closure": [
    "function f(a) { const g = () => { a = Y[a] + 1; }; g(); g(); return a; }",
    "return f(2);",
  ],
  "a logical assignment": [
    "function f(a, b) { a ||= Y[b] + 1; b &&= Y[a & 7] + 1; return a * 10 + b; }",
    "return f(0, 2) * 100 + f(3, 1);",
  ],
  "one parameter by way of another": ["function f(a, b) { a = b = Y[a] + 1; return a + b; }", "return f(2, 3);"],
  "a comma": ["function f(a) { a = (o, Y[a] + 1); return a; }", "return f(2);"],
};

/** Whatever the arrays are, the answer is that of the JS engine. */
const EITHER: Readonly<Record<string, Program>> = {
  "an element itself": ["function f(a) { a = Y[a]; return a === undefined ? 100 : a; }", "return f(2) * 10 + f(o);"],
  "an element or a default": ["function f(a) { a = Y[a] || 9; return a; }", "return f(2) * 10 + f(o);"],
  "a parameter that takes a string later": [
    'function f(a) { a = Y[a] + 1; if (a > 5) a = "abc"; return a; }',
    'return (f(2) === "abc" ? 1 : 2) * 10 + f(5);',
  ],
  "a rest parameter": ["function f(...a) { a = Y[a[0]] + 1; return a; }", "return f(2) * 10 + (f(o) | 0);"],
};

describe.each(["wasmgc", "linear"] as const)("stores into parameters on %s", (backend) => {
  const compare = async ([helpers, body]: Program) => {
    const source = numberProgramSource([`${DATA}\n${helpers}`, `start(); o += 0; ${body}`]);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };
  it.each(Object.entries(MEMORY))("%s", async (_name, program) => {
    expect((await compare(program)).realm).toBe(false);
  });
  it.each(Object.entries(EITHER))("like the JS engine: %s", async (_name, program) => {
    await compare(program);
  });
});
