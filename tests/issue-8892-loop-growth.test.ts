// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8892: a variable that grows in a loop is an i32 where the passes of the loop, or a test in front of its use, bound it.
 * The first table holds loops whose IR has no f64. The programs of the second one leave a bound that is a little too
 * narrow, by what they start from or by how often they run.
 */
import { describeIntegerLoops, describeNumberPrograms } from "./helpers/integer-programs.js";

const INTEGER_LOOPS: Record<string, string> = {
  "a sum of bytes": `let n = 0; for (let i = 0; i < 1000; i++) n = n + BYTES[i & 63]; return n;`,
  "a position that moves on by one or by three": `let at = 0; let h = 0; for (let i = 0; i < 64; i++) { h = h ^ BYTES[at & 63]; at = at + 1; if (BYTES[i] > 9) at = at + 2; } return h;`,
  "a position that an inner loop moves on": `let at = 0; let h = 0; for (let j = 0; j < 64; j++) for (let i = 0; i < 9; i++) { at = at + 1; h = h ^ at; } return h;`,
  "a position that three loops move on": `let at = 0; let h = 0; for (let k = 0; k < 64; k++) for (let j = 0; j < 64; j++) for (let i = 0; i < 9; i++) { at = 1 + at; h = h ^ at; } return h;`,
  "a position that moves on by what an inner loop adds up": `let at = 0; let h = 0; for (let i = 0; i < 64; i++) { let size = 0; let k = 0; while (k < 9) { k = k + 1; size = size + 1 + (BYTES[k] & 1); } at = at + size; h = h ^ at; } return h;`,
  "a sum of sums of sums": `let h = 0; let a = 0; let b = 0; let c = 0; let d = 0; for (let i = 0; i < 9; i++) { a = a + 3; b = b + a; c = c + b; d = d + c; h = h ^ d; } return h;`,
  "a position in a loop that counts down": `let at = 0; let h = 0; for (let i = 640; i > 0; i--) { at = at + 3; h = h ^ at; } return h;`,
  "a position that counts down": `let at = 5000; let h = 0; for (let i = 0; i < 640; i++) { at = at - 3; h = h ^ (at + 1); } return h;`,
  "a sum that leaves the loop where it gets large": `let n = 0; let h = 0; for (let i = 0; i < 640; i++) { n = n + BYTES[i & 63]; if (n > 1000) break; h = h ^ (n * 2000000); } return h;`,
  "a product behind the test of its factor": `let h = 0; let size = 0; for (let i = 0; i < 64; i++) { size = WORDS[i & 15] >>> 0; if (size < 10) h = h ^ (size * 200000000); } return h;`,
  "a product behind two tests that both fail": `let h = 0; let n = 0; for (let i = 0; i < 64; i++) { n = INTS[i & 15] | 0; if (n < -9 || n > 9) continue; h = h ^ (n * 200000000); } return h;`,
  "a product behind the opposite of two tests": `let h = 0; let n = 0; for (let i = 0; i < 64; i++) { n = INTS[i & 15] | 0; if (!(n < -9 || n > 9)) h = h ^ (n * 200000000); } return h;`,
  "a product behind a loop that its factor has ended": `let h = 0; let n = 0; for (let i = 0; i < 64; i++) { n = WORDS[i & 15] >>> 0; while (n > 8) n = n - 8; h = h ^ (n * 4000000000); } return h;`,
  "a counter that the body tests again": `let h = 0; for (let i = 0; i < 1000; i++) { if (i < 5) h = h ^ 1; h = h ^ (i * 4000000); } return h;`,
  "a step that depends on what the body has read": `let h = 0; for (let i = 0; i < 1000; i += (h & 1) + 1) { if (i > 5) h = h ^ (i * 1000); h = h ^ i; } return h;`,
  "an inner counter that has two ways out of its loop": `let h = 0; for (let i = 0; i < 1000; i++) { let j = 0; while (j < i && BYTES[j & 63] > 7) { if (BYTES[j & 63] === 9) break; j = j + 1; } h = h ^ (j * 1000); } return h;`,
  "the largest counter so far": `let h = 0; let most = 0; for (let i = 0; i < 1000; i += 7) { if (i > most) most = i; h = h ^ (most * 1000); } return h;`,
};

const PROGRAMS: Record<string, string> = {
  "a sum that passes int32 in the last pass": `let n = 2147483600; let s = 0; for (let i = 0; i < 48; i++) { n = n + 1; s = s + n / 2; } return s;`,
  "a sum that passes uint32": `let n = 4294967200; for (let i = 0; i < 33; i++) n = n + 3; return n;`,
  "a sum that an inner loop takes past int32": `let n = 0; for (let j = 0; j < 3; j++) for (let k = 0; k < 4; k++) n = n + 268435456; return n;`,
  "a difference that passes int32": `let n = -2147483600; for (let i = 0; i < 17; i++) n = n - 3; return n;`,
  "a sum that passes the safe integers": `let x = 9007199254740980; let n = 0; for (let i = 0; i < 40; i++) { x = x + 3; n = (n * 5 + (x | 0)) | 0; } return n;`,
  "a sum that gets infinite, less itself, as an index": `BYTES[0] = 9; let x = 1; let n = 0; for (let i = 0; i < 1100; i++) { x = x + x; n = (n * 3 + (BYTES[x - x] | 0)) % 1000003; } return n;`,
  "a counter that rounding stops": `let x = 9007199254740986; let next = 0; let n = 0; INTS[0] = 0; while (true) { next = x + 2 - 1; if (next > 9007199254740991) break; x = next; n = n + 268435456; INTS[0] = INTS[0] + 1; if (INTS[0] > 99) break; } return n;`,
  "a sum that rounding makes larger than its steps": `let x = (BYTES[0] & 3) + 2147483328; for (let i = 0; i < 100; i++) x = x + 9007199254740991 - 9007199254740989 + 1; return x;`,
  "a sum that rounding makes larger in two large steps": `let x = (BYTES[0] & 3) + 2147483328; for (let i = 0; i < 100; i++) x = x + 4503599627370496 + 4503599627370495 - 9007199254740989 + 1; return x;`,
  "a sum that rounding makes larger on one of two ways": `let x = (BYTES[0] & 3) + 2147483328; for (let i = 0; i < 100; i++) if (INTS[i & 15] === 77) x = x + 1; else x = x + 9007199254740991 - 9007199254740989 + 1; return x;`,
  "a sum that gets infinite, times zero": `let x = 1; let n = 0; for (let i = 0; i < 1100; i++) { x = x + x; n = (n * 3 + (BYTES[x * 0 + 1] | 0)) % 1000003; } return n;`,
  "a counter that some passes do not move on": `let n = 0; INTS[0] = 0; for (let i = 0; i < 5; ) { n = n + 536870912; INTS[0] = INTS[0] + 1; if (INTS[0] < 20) continue; i = i + 1; } return n;`,
  "a counter that goes back": `let n = 0; INTS[0] = 0; for (let i = 0; i < 5; i++) { n = n + 536870912; INTS[0] = INTS[0] + 1; if (INTS[0] < 20) i = i - 1; } return n;`,
  "two counters that move against each other": `let n = 0; let a = 0; let b = 9; while (a < b) { a = a + 1; b = b - 1; n = n + 1073741824; } return n;`,
  "a loop that starts a last pass behind its condition": `let n = 0; let i = 0; do { n = n + 715827883; i = i + 1; } while (i < 3); return n;`,
  "a loop that a break leaves in the middle of a pass": `let n = 2147483640; for (let i = 0; i < 9; i++) { n = n + 1; if (BYTES[i] === 259 - 34 * 1) break; n = n + 1; } return n;`,
  "a variable that is written behind its test": `let p = 0; let s = 0; for (let i = 0; i < 9; i++) { const isSmall = p < 10; p = p + 5; if (isSmall) s = s + p * 214748365; } return s;`,
  "a test from the pass before": `let p = 0; let s = 0; let wasSmall = false; for (let i = 0; i < 9; i++) { if (wasSmall) s = s + p * 3; wasSmall = p < 10; p = p + 1500000000; } return s;`,
  "tests that fail for NaN": `let s = 0; for (let i = 0; i < 9; i++) { const f = (i & 1) / (i & 2); let p = i * 1000000000; if (!(p < f)) s = s * 3 % 100003 + p; if (!(f < 5)) s = s * 3 % 100003 + (f | 0) + 1; } return s;`,
  "a bound that is a fraction": `let s = 0; for (let p = -9; p < 9; p++) { if (p > -2.5 && p <= 3.5) s = s * 7 + p + 3; if (!(p >= 1.5)) s = s + 1; } return s;`,
  "a condition that is one of two tests": `let p = 0; let s = 0; for (let i = 0; i < 9; i++) { if (i & 1 ? p < 5 : p < 4000000) s = s + p * 1000; p = p + 500000; } return s;`,
  "a bound itself, where the test for it fails": `let s = 0; for (let p = -9; p < 9; p++) { if (p < 2) s = s + 1; else if (p === 2) s = s + 10; if (p <= 2) s = s + 1; else if (p === 3) s = s + 100; if (p > 2) s = s + 1; else if (p === 2) s = s + 1000; if (2 >= p) s = s + 1; else if (p === 3) s = s + 10000; if (p >= 2) s = s + 1; else if (p === 1) s = s + 100000; } return s;`,
  "a square, on both sides of zero": `let s = 0; for (let p = -9; p < 9; p++) { if (p * p < 17) s = s * 9 + p + 5; else s = s + 0.5; if (!(p * p > 9)) s = s + p / 8; } return s;`,
  "a square below a bound that is below zero at first": `let s = 0; let bound = -5; for (let p = -9; p < 9; p++) { if (p * p < bound) s = s * 3 + p * 700000000; bound = bound + 1; } return s;`,
  "a square below a bound that is not a constant": `let s = 0; let p = 0; for (let i = 0; i < 40; i++) { p = (BYTES[i] & 15) - 8; const bound = (BYTES[i + 9] & 3) * 30 + 1; if (p * p < bound) s = (s * 3) % 1000003 + p * 400000000; } return s;`,
  "a product of a variable before and behind a write": `let s = 0; let q = 0; for (let p = 0; p < 9; p++) { q = 0; if (q * ((q = p), q) < 10) s = s + q * 1000000000; } return s;`,
  "a square that is at least a bound": `let s = 0; for (let p = -9; p < 9; p++) if (p * p >= 16) s = s * 3 % 1000003 + p * 700000000; return s;`,
  "a uint32 beside zero and an int32": `let s = 0; for (let i = 0; i < 16; i++) { const w = WORDS[i]; const n = INTS[i]; if (w > n) s = s * 3 % 1000003 + w; if (n < 0 && w >= 0) s = s * 3 % 1000003 + (w - n); } return s;`,
  "a variable that is equal to a bound or not": `let s = 0; for (let p = 0; p !== 12; p = p + 3) { if (p === 6) s = s + p * 1000000000; else s = s * 3 + p; } return s;`,
  "an index past uint32, a fraction, NaN and an infinity": `let n = 0; let f = 0.5; for (let i = 4294967290; i < 4294967300; i++) n = (n * 3 + (BYTES[i] | 0)) % 1000003; for (let i = 0; i < 2100; i++) { n = (n * 3 + (BYTES[f] | 0) + (BYTES[-f] | 0) + (BYTES[f - f] | 0)) % 1000003; f = f + f; } return n;`,
  "a loop in a loop that starts where the one before stopped": `let at = 0; let s = 0; for (let j = 0; j < 9; j++) { while (at < j * 300000000) at = at + 100000000; s = s + at; } return s;`,
  "a loop that no pass is left of": `let n = 7; for (let i = 5; i < 5; i++) n = n + 2147483647; let k = 9; while (k < 3) { k = k + 1; n = n + 2147483647; } return n * 3 + k;`,
};

/** `count` statements in a row, each by its number. */
const repeat = (count: number, statement: (k: number) => string): string =>
  Array.from({ length: count }, (_, k) => statement(k)).join(" ");

/** The analysis has to go through each of them once: with every step on a value twice, 2^40 would be left to do. */
const LONG_PROGRAMS: Record<string, string> = {
  "sums that each use the one before twice": `let s = 0; for (let i = 0; i < 9; i++) { const a0 = i; ${repeat(40, (k) => `const a${k + 1} = a${k} + a${k};`)} s = a40; } return s;`,
  "conditions that each use the one before twice": `let s = 0; for (let i = 0; i < 9; i++) { const c0 = i < 5; ${repeat(40, (k) => `const c${k + 1} = c${k} && c${k};`)} if (c40) s = s + i; } return s;`,
  "tests of one variable in a row": `let s = 0; for (let i = 0; i < 900; i++) { s = i * 2; ${repeat(2000, (k) => `if (s > ${k + 301}) return s * ${k};`)} } return s;`,
  "steps of one variable in a row": `let s = 0; for (let i = 0; i < 9; i++) { ${repeat(3000, (k) => `s = s + ${k & 7};`)} } return s;`,
};

describeIntegerLoops("#8892 a loop that a variable grows in", INTEGER_LOOPS);
describeNumberPrograms("#8892 answers what the JS engine does at the ends of a bound", PROGRAMS);
describeNumberPrograms("#8892 answers what the JS engine does in a long function", LONG_PROGRAMS);
