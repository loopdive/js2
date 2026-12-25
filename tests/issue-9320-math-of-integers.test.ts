// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9320: `-x`, `Math.abs`, `Math.min` and `Math.max` of integers are computed as integers. */
import { expect, it } from "vitest";
import {
  describeIntegerLoops,
  describeNumberPrograms,
  loopOf,
  type ProgramWithFunctions,
} from "./helpers/integer-programs.js";

const loop = (body: string, passes = 64): string => `for (let i = 0; i < ${passes}; i++) { ${body} }`;
const checksum = (term: string): string =>
  `let h = 7; ${loop(`const v = INTS[i & 15] % 1000; h = (h * 3 + ${term}) % 65521;`)} return h | 0;`;

const INTEGER_LOOPS: Record<string, string> = {
  "a negation": checksum("-v"),
  "a negation as an index": `let h = 7; ${loop("const d = i - 63; h = (h * 3 + BYTES[-d]) | 0;")} return h;`,
  "a magnitude": checksum("Math.abs(v)"),
  "the smaller of two": checksum("Math.min(v, i)"),
  "the greater of two": checksum("Math.max(v, 3)"),
  "the smallest and the greatest of three": checksum("Math.min(v, i, 9) + Math.max(-5, v, i)"),
  "a number between two bounds": checksum("Math.max(0, Math.min(255, v))"),
};

const PROGRAMS: Record<string, string | ProgramWithFunctions> = {
  "zeros with a sign": `let h = 0; ${loop("const v = i - 3; h += 1 / -v + 1 / Math.min(-v, v) + 1 / Math.abs(-v) + 1 / Math.max(-v, v) + 1 / Math.max(-0, v & 0);", 7)} return h;`,
  "the bounds of int32": `let h = 0; ${loop("const v = INTS[i] | (i === 3 ? -2147483648 : 0); h = h * 3 % 1000003 + -v + Math.abs(v) + Math.min(v, -2147483648) + Math.max(v, 2147483647);", 16)} return h;`,
  "the word of a negation past int32": `let h = 7; ${loop("const v = WORDS[i & 15]; h = (h * 3 + (-v | 0) + (Math.abs(-v) | 0)) | 0;")} return h;`,
  "elements that may be missing": `let h = 7; ${loop("const a = Math.min(INTS[i], 5); const b = -INTS[i]; const c = Math.abs(BYTES[i * 2]); h = (h * 3 + (a === a ? a : 1) + (b === b ? b : 2) + (c === c ? c : 3)) % 65521;")} return h;`,
  fractions: `let h = 7; ${loop("const v = i / 4 - 5; h = h * 0.5 + -v + Math.abs(v) + Math.min(v, 1) + Math.max(v, i);")} return h;`,
  "the truth of a number": `let h = 7; ${loop("const v = INTS[i & 15] % 3; const m = Math.abs(v); h = (h * 3 + (v ? 1 : 2) + (m > 0 ? 4 : 5) + m) % 65521;")} return h;`,
  "functions that get integers": [
    "function clamp(v, low, high) { return Math.max(low, Math.min(high, v)); } function away(v) { return v < 0 ? -v : Math.abs(v); }",
    `let h = 7; ${loop("h = (h * 3 + clamp(i - 20, -5, 25) + away(i - 9)) % 65521;")} return h;`,
  ],
};

describeIntegerLoops("#9320 methods of integers", INTEGER_LOOPS);

it("#9320 the truth of a number stays one test", () => {
  const ir = loopOf(`let h = 7; ${loop("h = (h * 3 + (INTS[i & 15] ? 1 : 2)) | 0;")} return h;`);
  expect(ir).not.toContain("select");
});

describeNumberPrograms("#9320 answers what the JS engine does", PROGRAMS);
describeNumberPrograms("#9320 answers what the JS engine does for the loops above", INTEGER_LOOPS);
