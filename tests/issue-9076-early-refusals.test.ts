// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9076) A size written as a shift, and a constant that is named like the global object, keep typed arrays memory of
 * numbers. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { bitwiseRange } from "../src/ir/analysis/operator-ranges.js";
import { sourceMayWriteGlobalObject } from "../src/shared/intrinsic-prototype-writes.js";
import { ts } from "../src/ts-api.js";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

const INT32 = [-(2 ** 31), 2 ** 31 - 1] as const;

describe("the range of a shift", () => {
  it.each([
    [
      [1, 1],
      [11, 11],
      [2048, 2048],
    ],
    [
      [-3, 5],
      [2, 2],
      [-12, 20],
    ],
    [
      [1, 1],
      [0, 0],
      [1, 1],
    ],
    [
      [-1, -1],
      [31, 31],
      [-(2 ** 31), -(2 ** 31)],
    ],
    [[1, 1], [31, 31], INT32],
    [[0, 2 ** 31], [0, 0], INT32],
    [
      [1, 1],
      [32, 32],
      [1, 1],
    ],
    [[1, 1], [-1, -1], INT32],
    [[1, 1], [1, 2], INT32],
  ] as const)("%j << %j", (left, right, expected) => {
    const [value, count] = [left, right].map(([min, max]) => ({ min, max }));
    expect(bitwiseRange("js.shl", value, count)).toEqual({ min: expected[0], max: expected[1] });
  });
});

describe("whether the global object escapes", () => {
  it.each([
    ["const window = [1]; window[k] = 1;", false],
    ["let [self] = a; f(self);", false],
    ["class global {} f(global);", false],
    ["window[k] = 1;", true],
    ["var window = [1]; window[k] = 1;", true],
    ["{ const window = [1]; } window[k] = 1;", true],
    ["function g(window) {} window[k] = 1;", true],
    ["declare const window: any; window[k] = 1;", true],
    ["const window = 1; f(o.window);", true],
    ["const window = globalThis; window[k] = 1;", true],
    ["const window = 1; this[k] = 1;", true],
  ])("%s", (source, escapes) => {
    const file = ts.createSourceFile("a.ts", source, ts.ScriptTarget.Latest, true);
    expect(sourceMayWriteGlobalObject(file)).toBe(escapes);
  });
});

const MEMORY = {
  "a length that is a shift": [
    "const BITS = 3; const SIZE = 1 << BITS; const X = new Int32Array(SIZE); const Y = new Int32Array(SIZE + 1);",
    "for (let i = 0; i < SIZE; i++) { X[i] = i * 3; Y[i] = SIZE - i; } return X[Y[2]] * 10 + Y[X[1]];",
  ],
  "an array named `window`": [
    "const window = new Int32Array(8);",
    "for (let i = 0; i < 9; i++) window[i & 7] += i; return window[0] * 10 + window.length;",
  ],
} as const;

describe.each(["wasmgc", "linear"] as const)("typed arrays that are memory of numbers on %s", (backend) => {
  it.each(Object.entries(MEMORY))("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    expect(built.realm).toBe(false);
  });
});
