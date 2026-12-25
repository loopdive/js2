// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9292: a number is converted to 32 bits by its size, and each size answers what the JS engine does. */
import { describe, expect, it } from "vitest";
import { buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

/** Around each power of two where the conversion changes, and the numbers that are none. */
const NUMBERS = [
  ...[0, 1, 30, 31, 32, 33, 52, 53, 62, 63, 64, 83, 84, 85, 1023].flatMap((power) => [
    2 ** power,
    2 ** power * (1 + Number.EPSILON),
    2 ** power * (1 - Number.EPSILON / 2),
    2 ** power * 1.7320508,
  ]),
  2 ** 31 - 0.5,
  2 ** 31 + 0.5,
  2 ** 32 - 0.5,
  0,
  0.5,
  Number.MIN_VALUE,
  Infinity,
  NaN,
].flatMap((value) => [value, -value]);

const literal = (value: number): string => (Object.is(value, -0) ? "-0" : String(value));

const USERS: Readonly<Record<string, string>> = {
  "x | 0": "FLOATS[i] | 0",
  "x >>> 0": "FLOATS[i] >>> 0",
  "a store into an Int32Array": "(INTS[0] = FLOATS[i], INTS[0])",
  "a store into a Uint8Array": "(BYTES[0] = FLOATS[i], BYTES[0])",
  "Math.imul": "Math.imul(FLOATS[i], 3)",
  "Math.clz32": "Math.clz32(FLOATS[i])",
};

describe.each(["wasmgc", "linear"] as const)("#9292 conversions to 32 bits on %s", (backend) => {
  it.each(Object.entries(USERS))("%s", async (_name, converted) => {
    const source = `const FLOATS = new Float64Array(${NUMBERS.length}); const INTS = new Int32Array(1); const BYTES = new Uint8Array(1);
      ${NUMBERS.map((value, i) => `FLOATS[${i}] = ${literal(value)};`).join("\n")}
      export function run() { let sum = 0; for (let i = 0; i < ${NUMBERS.length}; i++) sum = (sum * 31 + (${converted}) + 4294967296) % 1000000007; return sum; }`;
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});
