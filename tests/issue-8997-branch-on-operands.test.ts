// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8997: each operand of `&&` and `||` in a condition branches on its own. The first table holds conditions that make no
 * value; the second one programs whose arms jump, fall through or are written once behind both ways into them.
 */
import { describe, expect, it } from "vitest";
import { describeNumberPrograms, loopOf } from "./helpers/integer-programs.js";

// `k === 2` is a test for a number first, whose other arm is the constant false.
const COUNT =
  "function count(k, n) { let r = 0; for (let i = 0; i < n; i++) { if (k === 2 && i > 3) r = r + 1; else r = r + 3; } return r; }";
const THROWER = "function thrower(i) { if (i > 5) throw 7; return (i & 1) === 0; }";

const VALUE_OF_ARMS = /: ((bool|i32) = if|bool = slot\.read) /;

const CONDITIONS: Record<string, string> = {
  "&& in the head of the loop": `for (let i = 0; i < 64 && BYTES[i] !== 7; i++) n = (n + i) | 0;`,
  "|| in the head of the loop": `for (let i = 0; i < 9 || BYTES[i & 63] > 99; i++) n = (n + i) | 0;`,
  "&& of three in an if": `for (let i = 0; i < 16; i++) { if (i > 2 && INTS[i] > 0 && WORDS[i] < 9) n = (n + i) | 0; }`,
  "&& before an else": `for (let i = 0; i < 16; i++) { if (i > 2 && INTS[i] > 0) n = (n + i) | 0; else n = n ^ i; }`,
  "|| before an else": `for (let i = 0; i < 16; i++) { if (i < 2 || INTS[i] > 0) n = (n + i) | 0; else n = n ^ i; }`,
  "&& and || in each other": `for (let i = 0; i < 16; i++) { if ((i > 2 && INTS[i] > 0) || (n < 5 && WORDS[i] > 9)) n = (n + i) | 0; else n = n ^ i; }`,
  "&& before a break": `for (let i = 0; i < 16; i++) { if (i > 2 && INTS[i] > 0) break; n = n ^ i; }`,
  "?: with two operands behind &&": `for (let i = 0; i < 16; i++) { if (i > 2 && (INTS[i] > 3 && INTS[i] < 40 ? INTS[i] !== 7 : false)) n = (n + i) | 0; }`,
  "?: with two operands in the head of the loop": `for (let i = 0; i < 64 && (BYTES[i] > 3 && BYTES[i] < 40 ? BYTES[i] !== 7 : false); i++) n = (n + i) | 0;`,
};

const PROGRAMS: Record<string, string> = {
  "a search that ends in the array or behind it": `let n = 0; for (let k = 0; k < 40; k++) { let i = 0; while (i < 64 && BYTES[i] !== k) i++; n = n * 3 % 100003 + i; } return n;`,
  "an operand that moves the variable the next one reads": `let n = 0; let i = 0; while (i++ < 20 && (n = n + i) < 90) n = n + 1; return n * 100 + i;`,
  "an operand that runs only where the one before it holds": `let calls = 0; let n = 0; for (let i = 0; i < 9; i++) { if (i > 4 && (calls = calls + 1) > 2) n = n * 2 + i; else n = n + 1; } return n * 100 + calls;`,
  "a loop that goes on where one of two holds": `let n = 0; for (let i = 0; i < 3 || BYTES[i & 63] % 5 !== 0; i++) n = n * 3 % 100003 + i; return n;`,
  "continue and break in arms behind two operands": `let n = 0; for (let i = 0; i < 30; i++) { if (i > 3 && (BYTES[i] & 1) === 0) continue; if (i > 20 || n > 90000) { n = n + 7; break; } n = n * 3 % 100003 + i; } return n;`,
  "break of an outer loop": `let n = 0; outer: for (let i = 0; i < 9; i++) { for (let k = 0; k < 9; k++) { if (i > 3 && k > i) break outer; else n = n * 3 % 100003 + k; if (k > 5 || i === k) continue outer; n = n + 1; } } return n;`,
  "break of a labeled block out of an arm": `let n = 0; for (let i = 0; i < 9; i++) { done: { if (i > 2 && i < 7) { n = n + 1; if (i === 4 || i === 5) break done; n = n + 2; } else n = n * 3; n = n + 100; } } return n;`,
  "break of a switch out of an arm": `let n = 0; for (let i = 0; i < 9; i++) { switch (i & 3) { case 1: if (i > 1 && n > 5) { n = n + 1; if (i === 5) break; n = n * 2; } else n = n + 3; n = n + 10; default: n = n ^ i; } } return n;`,
  "return behind two operands": `for (let i = 0; i < 64; i++) { if (i > 9 && BYTES[i] % 7 === 3) return i; if (i > 60 || BYTES[i] === 999) return -i; } return 0;`,
  "a do loop with two operands and a continue": `let n = 0; let i = 0; do { i++; if (i === 3 || i === 5) continue; n = n * 3 % 100003 + i; } while (i < 20 && BYTES[i] !== 1); return n;`,
  "a do loop whose condition does not hold before it": `let n = 0; for (let k = 0; k < 9; k++) { let i = k * 9; do { n = n + 1; i = i + 1; } while (i < 40 && (BYTES[i] & 1) === 0); } return n;`,
  "an operand that writes a variable before a break": `let x = 0; let n = 0; for (let i = 1; i < 9; i++) { const c = i !== 2 && (x = i) > 3; if (i === 6) break; if (c) n = n + 1; } return x * 100 + n;`,
  "an operand that throws where a variable tells how far it came": `${THROWER} let n = 0; for (let i = 0; i < 9; i++) { let done = false; try { const hit = i > 2 && thrower(i); done = true; if (hit) n = n + 1; } catch (e) { n = n + 10; } finally { if (!done) n = n + 1000; } } return n;`,
  "an operand that writes a variable before a call that throws": `${THROWER} let n = 0; for (let i = 0; i < 9; i++) { let x = 0; let m = 0; try { const c = i > 2 && (x = i) > 3; m = m + (thrower(i) ? 1 : 2); if (c) n = n + 5 + m; else n = n + 1; } catch (e) { n = n * 100 + x; } } return n;`,
  "=== of a value that may be no number": `${COUNT} return count(2, 9) * 10000 + count("2", 9) * 100 + count(3, 9);`,
  "two conditions before the first of them is tested": `let n = 0; for (let i = 0; i < 9; i++) { const c = i > 2 && n < 99; const d = i > 4 && (n & 1) === 0; if (c) n = n * 3 + 1; if (d) n = n + 5; } return n;`,
  "an operand that always holds": `let n = 0; for (let i = 0; i < 9; i++) { if (i > 2 && (i & 7) < 8 && i < 7) n = n * 3 + i; else n = n + 1; } return n;`,
  "a loop in the condition's arm": `let n = 0; for (let i = 0; i < 9; i++) { if (i > 2 && i !== 5) { let k = 0; while (k < i && (k * k < 20 || i === 8)) k++; n = n * 3 % 100003 + k; } else { n = n + 1; } } return n;`,
  "operands that are numbers": `let n = 0; for (let i = 0; i < 20; i++) { if ((BYTES[i] & 3) && (i % 3) || (i & 8)) n = n * 3 % 100003 + i; else n = n + 1; } return n;`,
  "a condition that a variable keeps": `let n = 0; for (let i = 0; i < 20; i++) { const both = i > 3 && BYTES[i] > 60; if (both) n = n + 1; if (both || i === 2) n = n * 3 % 100003; } return n;`,
  "the same operand twice": `let n = 0; for (let i = 0; i < 9; i++) { const small = i < 4; if (small && small) n = n * 3 + 1; else n = n + 2; if (small || small) n = n + 5; } return n;`,
  "?: with two operands behind another one": `let n = 0; for (let i = 0; i < 64; i++) { if (i > 2 && (BYTES[i] > 3 && BYTES[i] < 90 ? (i & 1) === 0 : i > 40)) n = n * 3 % 100003 + i; else n = n + 1; } return n;`,
  "a counter that a later operand stops": `let n = 0; for (let i = 0; i >= 0 && i < 99 && n < 1000; i = i + 7) { n = n + (BYTES[i & 63] | 0); } return n;`,
};

describe("#8997 a condition of several operands", () => {
  it.each(Object.entries(CONDITIONS))("makes no value of %s", (_, loop) => {
    expect(loopOf(`let n = 0; ${loop} return n;`)).not.toMatch(VALUE_OF_ARMS);
  });

  it("makes no value of === where the value may be no number", () => {
    expect(loopOf('return count(2, 9) + count("2", 9);', COUNT)).not.toMatch(VALUE_OF_ARMS);
  });
});

describeNumberPrograms("#8997 answers what the JS engine does behind a condition of several operands", PROGRAMS);
