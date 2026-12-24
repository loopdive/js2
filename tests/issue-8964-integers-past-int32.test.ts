// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8964: an integer past int32 that f64 holds exactly is computed as an i64, and so is one that may be NaN, such as an
 * element of a typed array that may be missing.
 */
import { describe, expect, it } from "vitest";
import { describeIntegerLoops, describeNumberPrograms, loopOf } from "./helpers/integer-programs.js";

const WIDE: Record<string, string> = {
  "an index past int32":
    "const base = INTS[3]; let n = 0; for (let i = 0; i < 16; i++) n = (n + (INTS[base * 15 + i] | 0)) | 0; return n;",
  "a comparison with an element that may be missing":
    "const at = INTS[2] | 0; let n = 0; for (let i = 0; i < 40; i++) if (INTS[at + i] < 100) n = (n + 1) | 0; return n;",
  "an element that may be missing in a sum":
    "let n = 0; for (let i = 0; i < 40; i++) { const x = BYTES[i * 3]; if (x > 9) n = (n + x) | 0; } return n;",
  "a remainder of missing elements":
    "let n = 0; for (let i = 0; i < 40; i++) { const x = BYTES[i * 3] - 7; n = (n ^ x) >>> 1; } return n;",
  "a variable past int32":
    "let n = 0; for (let i = 0; i < 40; i++) { let x = INTS[i & 15]; if (i & 1) x = x * 3 - 5; if (x > 4000000000) n = (n + 1) | 0; } return n;",
};

const NUMBERS: Record<string, string> = {
  "a product past 2^53":
    "let n = 0; for (let i = 0; i < 16; i++) if (INTS[i] * INTS[15 - i] > 5) n = (n + 1) | 0; return n;",
  "a fraction": "let n = 0; for (let i = 0; i < 16; i++) if (INTS[i] * 0.5 > 5) n = (n + 1) | 0; return n;",
  "a product that may be -0":
    "let n = 0; for (let i = 0; i < 16; i++) if (1 / (INTS[i] * -3) > n) n = (n + 1) | 0; return n;",
  "a loop that adds to NaN in every pass":
    "let x = BYTES[70]; let n = 0; for (let i = 0; i < 40; i++) { x = x + 1000; if (x < 100) n = (n + 1) | 0; } return n;",
};

const COMPARISONS = ["<", "<=", ">", ">=", "===", "!=="];
const COUNT_BY_COMPARISON = COMPARISONS.map((op, bit) => `if (left ${op} right) n = n + ${1 << bit};`).join(" ");

const PROGRAMS: Record<string, string> = {
  "every comparison with the left one missing": `let n = 0; for (let i = 0; i < 32; i++) { const left = INTS[i]; const right = INTS[i & 7] * 3; ${COUNT_BY_COMPARISON} n = n * 3 % 1000003; } return n;`,
  "every comparison with the right one missing": `let n = 0; for (let i = 0; i < 32; i++) { const left = INTS[i & 7] * 3; const right = INTS[i]; ${COUNT_BY_COMPARISON} n = n * 3 % 1000003; } return n;`,
  "every comparison with both missing": `let n = 0; for (let i = 0; i < 32; i++) { const left = INTS[i] + 5; const right = INTS[i + 1] - 5; ${COUNT_BY_COMPARISON} n = n * 3 % 1000003; } return n;`,
  "every comparison at the ends of int32": `const ends = [-2147483649, -2147483648, 2147483647, 2147483648, 4294967295, 4294967296]; let n = 0; for (let i = 0; i < 36; i++) { const left = ends[i % 6] * 1; const right = ends[(i / 6) | 0] * 1; ${COUNT_BY_COMPARISON} n = n * 3 % 1000003; } return n;`,
  "sums and differences of two missing elements":
    "let n = 0; for (let i = 0; i < 40; i++) { const a = i & 1 ? INTS[i] - 3 : INTS[i + 1] + 7; const b = i & 2 ? INTS[i] - 5 : INTS[i + 1] + 9; const x = a - b; const y = a + b + a; n = n * 3 % 1000003 + (a > b ? 1 : 0) + (x === 0 ? 2 : 0) + (x < 5 ? 4 : 0) + (x > -5 ? 8 : 0) + (y < 5 ? 16 : 0) + (y > -5 ? 32 : 0); } return n;",
  "bitwise operators of integers past int32":
    "let n = 0; for (let i = 0; i < 16; i++) { const x = WORDS[i] * 1000 + INTS[i]; n = (n ^ x) + ((x | 0) & 255) + (x >>> 7) + (x >> 3) + (x << 2); n = n % 1000003; } return n;",
  "bitwise operators of a missing element":
    "let n = 0; for (let i = 8; i < 24; i++) { const x = INTS[i] + 3; n = (n ^ x) + (x | 9) + (x & 12) + ~x + (x >>> 1); n = n % 1000003; } return n;",
  "an index that wraps to a valid one as an int32":
    "let n = 0; for (let i = 0; i < 5; i++) { const at = 4294967296 * i + 3; n = n * 10 + (INTS[at] === undefined ? 1 : 2) + (INTS[at - 4294967296] === undefined ? 3 : 4); } return n;",
  "an index below zero and one from a missing element":
    "let n = 0; for (let i = -4; i < 20; i++) { const at = INTS[i] * 2; n = n * 3 + (INTS[at] === undefined ? 1 : 2); n = n % 1000003; } return n;",
  "a missing element that is handed out as a number":
    "let n = 0; for (let i = 10; i < 20; i++) { const x = INTS[i] * 2 + 1; if (x < 7) n++; if (x !== x) n = n + 100; ratio = x; } return n + (ratio === ratio ? 1 : 2);",
  "arms with and without a missing element":
    "let n = 0; for (let i = 0; i < 40; i++) { const x = i & 1 ? INTS[i] : i * 4000000000; n = n * 3 % 1000003 + (x > 100 ? 1 : 2) + (x <= 100 ? 5 : 7); } return n;",
  "rounding of integers past int32":
    "let n = 0; for (let i = 0; i < 20; i++) { const x = Math.floor(WORDS[i & 15] * 7 - INTS[i]); n = n * 3 % 1000003 + (x > 9 ? 1 : 2); n = n + (Math.trunc(x) & 3); } return n;",
  "-0 from an integer product":
    "let n = 0; for (let i = 0; i < 4; i++) { const x = (i & 1) * -4000000000; n = n * 3 + (1 / x < 0 ? 1 : 2); } return n;",
  "a variable of a loop past int32":
    "let x = 1; let n = 0; for (let i = 0; i < 60; i++) { x = x + 200000000; if (x > 5000000000) x = x - 5000000000; n = (n ^ x) >>> 1; } return n;",
  "a variable that is missing at first":
    "let best = INTS[99]; let n = 0; for (let i = 0; i < 16; i++) { if (!(best >= INTS[i])) best = INTS[i]; if (best > 5) n = n + 1; } return n;",
  "a missing element moved up in every pass":
    "let x = INTS[77]; let n = 0; for (let i = 0; i < 500; i++) { x = x + 1000000000000; if (x > 0) n++; if (x < 0) n++; if (!(x > 0)) n = n + 3; } return n;",
};

describeIntegerLoops("#8964 integers past int32", WIDE);

describe("#8964 what stays an f64", () => {
  it.each(Object.entries(NUMBERS))("%s", (_, body) => {
    expect(loopOf(body)).toMatch(/f64\.[gl]t/);
    expect(loopOf(body)).not.toContain("i64");
  });
});

describeNumberPrograms("#8964 answers what the JS engine does", PROGRAMS);
describeNumberPrograms("#8964 answers what the JS engine does for the loops above", { ...WIDE, ...NUMBERS });
