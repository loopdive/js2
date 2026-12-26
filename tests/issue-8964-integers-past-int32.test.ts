// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8964: an integer past int32 that f64 holds exactly is computed as an i64, and so is one that may be NaN, such as an
 * element of a typed array that may be missing.
 */
import { describe, expect, it } from "vitest";
import {
  describeIntegerLoops,
  describeNumberPrograms,
  loopOf,
  type ProgramWithFunctions,
} from "./helpers/integer-programs.js";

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

/** `x` is an integer or missing in 40 passes, and no int32 can hold what is computed from it. */
const eachMaybeMissing = (body: string): string =>
  `let n = 0; for (let i = 0; i < 40; i++) { let x = INTS[i] * 1; if (i & 1) x = INTS[i >> 1] - 4; ${body} } return n;`;

/** `x` is computed as an i64 where nothing else writes it. */
const eachRewritten = (rewrite: string): string =>
  `let n = 0; let x = 5; for (let i = 0; i < 20; i++) { x = 5000000000 - i; if (x > 4999999990) n = (n + 1) | 0; ${rewrite} n = (n ^ x) | 0; } return n;`;

const PROGRAMS: Record<string, string | ProgramWithFunctions> = {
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
  "a product of a number that may be missing": eachMaybeMissing(
    "const y = x * 3; if (y > 5) n = (n + 1) | 0; if (y < 5) n = (n + 100) | 0;",
  ),
  "the low bits of a number that may be missing": eachMaybeMissing(
    "const y = x + 3; if (y > 5) n = (n + 1) | 0; n = (n ^ y) >>> 1;",
  ),
  "a number that may be missing as an argument": [
    "function keep(x) { let r = 0; for (let k = 0; k < 3; k++) r = r + x / 7; return r; }",
    eachMaybeMissing("const y = x + 3; if (y > 5) n = (n + 1) | 0; const z = keep(y); if (z !== z) n = (n + 100) | 0;"),
  ],
  "a number that a test turns away, or that is missing": eachMaybeMissing(
    "if (!(x < 100)) { const y = x - 100; if (y >= 0) n = (n + 1) | 0; else n = (n + 100) | 0; if (x >= 100) n = n + 10000 | 0; }",
  ),
  "a bound that may be missing":
    "let n = 0; for (let i = 0; i < 40; i++) { let b = INTS[i] * 1; if (i & 1) b = 5; let x = INTS[(i * 3) & 15] | 0; if (i & 2) x = x + 4000000000; if (!(x < b)) { if (x >= -2147483648) n = n + 1000 | 0; if (x > 6442450941) n = n + 1 | 0; } if (!(x > b)) { if (x > 2147483647) n = n + 1 | 0; } } return n;",
  "a uint32 beside a number below zero":
    "let n = 0; for (let i = 0; i < 40; i++) { let x = WORDS[i & 15]; if (i & 1) x = WORDS[(i + 1) & 15] - 9; if (x > 2147483649) n = (n + 1) | 0; if (x < 0) n = (n + 100) | 0; } return n;",
  "a uint32 as an argument": [
    "function pick(x, i) { let r = 0; for (let k = 0; k < 4; k++) { let y = x === 2962962963 ? INTS[i + k] * 1 : 7; if (k & 1) y = 5000000000 - k; if (y < 5) r = (r + 1) | 0; r = (r ^ y) >>> 1; } return r; }",
    "let n = 0; for (let i = 0; i < 40; i++) n = (n + pick(WORDS[i & 15] >>> 0, i)) | 0; return n;",
  ],
  "a uint32 as a result": [
    "function mix(x, k) { let r = x; for (let j = 0; j < 4; j++) r = (r ^ k) >>> 0; return r; }",
    "let n = 0; for (let i = 0; i < 40; i++) if (1 / ((mix(WORDS[i & 15], i) | 0) * (i & 1)) < 0) n = n + i; return n;",
  ],
  "the code unit at an index past int32":
    'let n = 0; for (let i = 0; i < 16; i++) { let x = i * 4294967296 + 1; if (i & 1) x = i * 3000000000; if (x > 5) n = (n + 1) | 0; n = n + ("abcdef".charCodeAt(x) > 0 ? 100 : 1); } return n | 0;',
  "a number that is returned behind a loop": [
    "function get(i) { let x = INTS[i & 15] * 1 + 5; if (i & 1) x = INTS[i >> 1] - 4; for (let k = 0; k < 3; k++) if (x > k) seed = (seed + 1) | 0; return x; }",
    "let n = 0; for (let i = 0; i < 40; i++) { const y = get(i); if (y > 4) n = (n + 1) | 0; n = (n ^ y) >>> 1; } return n + seed;",
  ],
  "a missing element in a variable of the module and in an array of numbers": [
    "const RATIOS = new Float64Array(4); function at(i) { let k = i; while (k > 30) k = k - 30; return INTS[k]; }",
    "let n = 0; for (let i = 0; i < 40; i++) { ratio = INTS[i]; RATIOS[i & 3] = INTS[i + 5]; const x = ratio + 1; const y = RATIOS[i & 1] + 1; const z = at(i) + 1; if (x > 5) n = n + 1; if (y > 5) n = n + 100; if (z > 5) n = n + 10000; if (!(x > 5)) n = n + 3; if (!(y > 5)) n = n + 7; if (z !== z) n = n + 13; } return n;",
  ],
  "a missing element in an array of integers above zero": [
    "const ABOVE_ZERO = new Uint8Array([5, 6, 7, 8]);",
    "let n = 0; for (let i = 0; i < 9; i++) { ABOVE_ZERO[i & 1] = ABOVE_ZERO[i]; const y = ABOVE_ZERO[i & 1] * -1; if (1 / y < -5) n = n + 1; } return n;",
  ],
  "a missing element that 600 sums move": `let x = INTS[position + 40] * 1; ${"if (!(x >= 1)) x = x + 9007199254740000; ".repeat(600)} return x > 5 ? 1 : 2;`,
  "a variable that a switch writes too": eachRewritten(
    "switch (i & 3) { case 0: x = INTS[i & 15] * 3; break; case 1: n = (n + 1) | 0; }",
  ),
  "a variable that a try writes too": eachRewritten(
    "try { x = INTS[i & 15] * 3; if (i > 18) throw 1; } catch (e) { n = (n + 1) | 0; }",
  ),
  "a variable that a for-of loop writes too": eachRewritten("for (const v of [1, 2, 3]) x = INTS[(i + v) & 15] * 3;"),
  "a variable that a switch writes too as an argument": [
    "function half(x) { let r = 0; for (let k = 0; k < 3; k++) r = r + x / 2; return r; }",
    eachRewritten("switch (i & 3) { case 0: x = 7; } n = (n + half(x)) | 0; x = 1;"),
  ],
  "a variable of a loop past int32":
    "let x = 1; let n = 0; for (let i = 0; i < 60; i++) { x = x + 200000000; if (x > 5000000000) x = x - 5000000000; n = (n ^ x) >>> 1; } return n;",
  "a variable that is missing at first":
    "let best = INTS[99]; let n = 0; for (let i = 0; i < 16; i++) { if (!(best >= INTS[i])) best = INTS[i]; if (best > 5) n = n + 1; } return n;",
  "a missing element moved up in every pass":
    "let x = INTS[77]; let n = 0; for (let i = 0; i < 500; i++) { x = x + 1000000000000; if (x > 0) n++; if (x < 0) n++; if (!(x > 0)) n = n + 3; } return n;",
};

describeIntegerLoops("#8964 integers past int32", WIDE);

it("#8964 a sum with a number that a test keeps from being NaN is an int32", () => {
  const loop = loopOf(
    "let n = 0; for (let i = 0; i < 40; i++) { let x = BYTES[i * 3]; if (i & 1) x = 7; if (x > 9) n = (n + x) | 0; } return n;",
  );
  expect(loop).toContain("i32.add");
  expect(loop).not.toMatch(/i64\.add|f64/);
});

describe("#8964 what stays an f64", () => {
  it.each(Object.entries(NUMBERS))("%s", (_, body) => {
    expect(loopOf(body)).toMatch(/f64\.[gl]t/);
    expect(loopOf(body)).not.toContain("i64");
  });
});

describeNumberPrograms("#8964 answers what the JS engine does", PROGRAMS);
describeNumberPrograms("#8964 answers what the JS engine does for the loops above", { ...WIDE, ...NUMBERS });
