// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8965: an element outside of a typed array is NaN where it is compared or added. Where that decides the operator, the
 * arm of the test of the index answers it, and the element stays an integer.
 */
import { describe, expect, it } from "vitest";
import { describeIntegerLoops, describeNumberPrograms, loopOf } from "./helpers/integer-programs.js";

const INTEGERS: Record<string, string> = {
  "an element below a number": `let n = 0; for (let i = 0; i < 99; i++) if (BYTES[i] < 50) n = (n + i) | 0; return n;`,
  "a number that is not an element": `let n = 0; for (let i = 0; i < 99; i++) if (n !== INTS[i]) n = (n + i) | 0; return n;`,
  "two elements": `let n = 0; for (let i = 0; i < 99; i++) if (BYTES[i] >= INTS[i]) n = (n + i) | 0; return n;`,
  "an element in the head of the loop": `let n = 0; for (let i = 0; i < 99 && BYTES[i] !== 7; i++) n = (n + i) | 0; return n;`,
  "a sum that grows by an element of one arm or the other": `let at = 0; let h = 0; for (let i = 0; i < 64; i++) { h = h ^ at; at = i & 1 ? at + BYTES[i] : 3 + at; } return h;`,
};

const PROGRAMS: Record<string, string> = {
  "every comparison with an element that may be missing": `let n = 0; for (let i = 60; i < 68; i++) for (let k = -300; k < 300; k = k + 150) { n = n * 2 % 1000003 + (BYTES[i] < k ? 1 : 0); n = n * 2 % 1000003 + (k <= BYTES[i] ? 1 : 0); n = n * 2 % 1000003 + (BYTES[i] === k ? 1 : 0); n = n * 2 % 1000003 + (BYTES[i] !== k ? 1 : 0); n = n * 2 % 1000003 + (!(BYTES[i] > k) ? 1 : 0); } return n;`,
  "missing against missing": `let n = 0; for (let i = 14; i < 18; i++) { n = n * 2 + (INTS[i] === WORDS[i] ? 1 : 0); n = n * 2 + (INTS[i] !== INTS[i] ? 1 : 0); n = n * 2 + (INTS[i] <= INTS[i] ? 1 : 0); } return n;`,
  "arithmetic on an element that may be missing": `let n = 0; for (let i = 14; i < 18; i++) { const sum = INTS[i] + i; n = n * 5 + (sum > 0 ? 1 : sum <= 0 ? 2 : 3); n = n ^ (INTS[i] * 3); const d = WORDS[i] - 1; if (d !== d) n = n + 100; } return n;`,
  "an index that is no integer": `let n = 0; for (let i = 0; i < 8; i = i + 0.5) { if (BYTES[i] >= 0) n = n * 3 % 1000003 + i; if (BYTES[-i] === 0) n = n + 0.25; } return n;`,
  "a store between the element and its test": `let n = 0; for (let i = 0; i < 20; i++) { const old = INTS[i]; INTS[i] = i * 3; if (old < INTS[i]) n = n * 3 % 1000003 + i; else n = n + 1; } return n;`,
  "a variable written between a choice and its test": `let n = 0; let k = 3; for (let i = 0; i < 70; i++) { const chosen = i & 1 ? k : NaN; k = k + 9; if (chosen < k - 5) n = n + k; else n = n + 1; if (k > 80) k = i & 7; } return n;`,
  "a break between the element and its test": `let n = 0; for (let i = 0; i < 70; i++) { const element = BYTES[i]; if (i === 66) break; if (element !== 111) n = n * 3 % 1000003 + i; } return n;`,
  "a write in the other operand": `let n = 0; let k = 0; for (let i = 12; i < 24; i++) { if (INTS[i] < (i > 13 ? k++ : 0)) n = n + 100; const sum = INTS[i] + (i > 13 ? (k = k + 1) : 0); if (sum > 2) n = n + 1; } return n * 100 + k;`,
  "a call in the other operand": `const next = (x) => { position = position + 1; return x; }; let n = 0; for (let i = 0; i < 8; i++) if ((i > 4 ? NaN : 1) < (i > 2 ? next(i) : 5)) n = n + 1; return n * 100 + position;`,
  "an exception in the other operand": `let n = 0; for (let i = 12; i < 20; i++) { try { if (INTS[i] < (i & 1 ? null.x : 5)) n = n + 1; n = n + 10; } catch (e) { n = n + 100; } } return n;`,
  "a write in the arm that decides": `let n = 0; let k = 0; for (let i = 0; i < 9; i++) if (5 > (i & 1 ? (k++, NaN) : i)) n = n + 1; return n * 100 + k;`,
  "constants chosen by a condition": `let n = 0; for (let i = 0; i < 40; i++) { const sign = i % 3 === 0 ? -1 : 1; if (-sign > 0) n = n + i; if ((i & 1 ? 4 : NaN) !== (i & 2 ? 4 : i)) n = n * 3 % 1000003; if ((i & 4 ? 0 : -0) * i === 0) n = n + (1 / ((i & 8 ? 0 : -0) * 2) > 0 ? 7 : 9); } return n;`,
  "a sum of elements in a comparison": `let n = 0; for (let i = 8; i < 20; i++) { if (INTS[i] - WORDS[i] < 100) n = n * 3 + 1; if (BYTES[i] + INTS[i] + WORDS[i] >= 9) n = n * 3 % 1000003 + 2; } return n;`,
  "a break behind a choice that writes": `let n = 0; let k = 0; for (let i = 0; i < 9; i++) { const chosen = i & 1 ? (k = k + 1) : NaN; if (i === 7) break; if (chosen < 9) n = n + 1; } return n * 100 + k;`,
  "a sum that starts again in one arm": `let at = 0; let h = 0; for (let i = 0; i < 99; i++) { h = (h * 3 + at) % 1000003; at = i % 9 === 0 ? -40000000 : i % 7 === 0 ? at : at * 2 + BYTES[i & 63]; } return h;`,
  "a sum that passes 32 bits by one of the arms": `let at = 0; let h = 0; for (let i = 0; i < 64; i++) { h = (h * 3 + at) % 1000003; at = i & 1 ? at + 1 : at + 100000000; } return h;`,
  "a store whose index is tested before its value": `for (let i = 12; i < 20; i++) INTS[i] = (i * 7) ^ INTS[i - 4]; let n = 0; for (let i = 0; i < 16; i++) n = (n * 31 + INTS[i]) | 0; return n;`,
};

describe("#8965 a missing element", () => {
  it("is decided where the index is tested", () => {
    const loop = loopOf(INTEGERS["a number that is not an element"]!);
    expect(loop).not.toMatch(/: \S+ = if /);
    expect(loop.match(/i32\.lt_u|i32\.ne/g)).toEqual(["i32.lt_u", "i32.ne"]);
  });
});

describeIntegerLoops("#8965 an element compared with an integer", INTEGERS);
describeNumberPrograms("#8965 answers what the JS engine does for elements that may be missing", PROGRAMS);
