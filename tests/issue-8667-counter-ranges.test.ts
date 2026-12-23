// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8667: a loop counter whose start, step or bound is another counter is an i32 on both backends, and answers what the
 * JS engine does. The shape tests look for what an f64 counter needs in the innermost loop. The programs sit where an
 * int32 and a JS number part: at -0, NaN, fractions and 2^31, and where a counter is not what its loop's head says.
 */
import binaryen from "binaryen";
import { describe, expect, it } from "vitest";
import { expected, program, runAll } from "./helpers/number-vector-programs.js";
import { randomCounterFunction } from "./helpers/random-counter-loops.js";
import { watFunction } from "./helpers/wat-functions.js";

const TARGETS = ["standalone", "linear"] as const;

/** A module of many functions takes longer than the default limit on a loaded machine. */
const MANY_FUNCTIONS_MS = 180_000;

const FILL = "const n = 90; const p = []; for (let k = 0; k < n; k = k + 1) p.push(k * 7919 % 101);";

/** Loops whose counter the front end stores as an i32 itself. */
const INT32_HEADS = ["i = 0; i < 90; i++", "i = 0; i <= 90; i++", "i = 90; i > 0; i--", "i = 90; i >= 0; i--"];

/** Each has one innermost loop, which is the last one. */
const INTEGER_LOOPS: Record<string, string> = {
  sieve: `${FILL} for (let i = 2; i * i < n; i = i + 1) if (p[i] > 1) for (let j = i * i; j < n; j = j + i) p[j] = 0; return p[89];`,
  "a sieve with short steps": `${FILL} for (let i = 2; i * i <= n; i++) if (p[i] > 1) for (let j = i * i; j < n; j += i) p[j] = 0; return p[89];`,
  "a triangle": `${FILL} for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (p[j] > p[i]) p[j] = 0; return p[89];`,
  "a triangle from the end": `let s = 0; for (let i = 89; i >= 0; i--) for (let j = i; j >= 0; j = j - 1) if (j === 50) s = 1; return s;`,
  "a bound that shrinks": `${FILL} for (let i = 0; i < n; i++) for (let j = 0; j < n - i - 1; j++) if (p[j] > p[j + 1]) p[j] = 0; return p[89];`,
  ...Object.fromEntries(
    INT32_HEADS.map((head) => [
      `a start from the counter of (${head})`,
      `let s = 0; for (let ${head}) for (let j = i * 2; j < 300; j = j + 1) if (j === 50) s = 1; return s;`,
    ]),
  ),
};

const PROGRAMS: Record<string, string> = {
  "a large step close to 2^31": `let n = 0; for (let k = 1000000; k < 2000000; k = k + 500000) for (let j = 2147000000; j < 2147483647; j = j + k) { n = n + 1; if (n > 50) break; } return n;`,
  "a bound past 2^31": `let n = 0; let last = 0; for (let k = 1000000; k < 3000000; k = k + 1000000) for (let j = 2147000000; j < 2149000000; j = j + k) { n = n + 1; last = j; if (n > 50) break; } return last + n;`,
  "a last step that just fits": `let n = 0; let after = 0; for (let k = 1; k < 3; k = k + 1) { let j = 2147483640; for (; j < 2147483646; j = j + k) n = n + 1; after = after + j; } return after * 10 + n;`,
  "a last step that just does not": `let n = 0; let after = 0; for (let k = 1; k < 4; k = k + 1) { let j = 2147483640; for (; j < 2147483647; j = j + k) n = n + 1; after = after + j; } return after * 10 + n;`,
  "the least int32": `let after = 0; for (let k = 1; k < 4; k = k + 1) { let j = -2147483640; for (; j > -2147483648; j = j - k) after = after + 1; after = after + j; } return after;`,
  "a start past 2^31, from behind a loop": `let i = 0; for (; i < 2100000000; i = i + 40000000) { } let n = 0; let j = i + 47000000; for (; j > 2100000000; j = j - 30000000) n = n + 1; return j * 10 + n;`,
  "the least value behind a loop that runs down": `let i = 0; for (; i > -2100000000; i = i - 40000000) { } let n = 0; let j = i - 47000000; for (; j < -2100000000; j = j + 30000000) n = n + 1; return j * 10 + n;`,
  "a start that a loop before carried past 2^31": `let i = 2147483000; for (; i < 2147483640; i = i + 100) { } let n = 0; let j = i; for (; j > 2147483000; j = j - 50) n = n + 1; return n * 100 + j % 100;`,
  "a bound that an outer counter carries past 2^31": `let n = 0; for (let k = 0; k < 10; k = k + 1) { let j = 2147483600; for (; j < 2147483640 + k; j = j + 1) { n = n + 1; if (n > 900) break; } n = n + j % 100; } return n;`,
  "a start below a sum that wrapped": `let s = 0; for (let k = 0; k < 20; k++) for (let j = ((2147483640 + k) | 0) - 20; j < -2147483600; j = j + 7) s = s * 3 % 100003 + j % 1000; return s;`,
  "a sum next to the counter": `let sum = 0; for (let i = 0; i < 10; i = i + 1) sum = sum + 300000000; return sum;`,
  "a sum of a counter next to it": `let sum = 0; let back = 0; for (let i = 0; i < 100000; i = i + 1) { sum = sum + i; back = back - i; } return sum * 3 + back;`,
  "a step that can be 0": `let n = 0; for (let k = 0; k < 3; k = k + 1) for (let j = 0; j < 10; j = j + k) { n = n + 1; if (n > 100) break; } return n;`,
  "a step of either sign": `let n = 0; let s = 0; for (let k = -2; k < 3; k = k + 1) for (let j = 0; j < 10; j = j + k) { n = n + 1; s = s + j; if (n % 40 === 39) break; } return s * 1000 + n;`,
  "a step that runs away past -2^31": `let n = 0; let j = 0; for (; j < 10; j = j - 1000000000) { n = n + 1; if (n > 5) break; } return j + n;`,
  "a step of either sign that runs away past -2^31": `let s = 0; for (let k = -2; k < 3; k = k + 1) { let j = 0; let n = 0; for (; j < 10; j = j + k * 1000000000) { n = n + 1; if (n > 5) break; } s = s + j / 7; } return s;`,
  "adding a negative step": `let s = 0; for (let k = -3; k < 0; k = k + 1) { let j = 20; for (; j > 0; j = j + k) s = s * 3 % 10007 + j; s = s * 100 + j; } return s;`,
  "subtracting a counter": `let s = 0; for (let k = 1; k < 5; k = k + 1) { let j = 20; for (; j >= 0; j = j - k) s = s * 3 % 10007 + j; s = s * 10 + j; } return s;`,
  "a start of -0": `let s = 0; for (let j = -0; j < 3; j = j + 1) s = s + 1 / j; return s;`,
  "a start of -0 that stays": `let j = -0; for (; j < 0; j = j + 1) { } return 1 / j;`,
  "zero times a negative number": `let s = 0; for (let k = 0; k < 3; k = k + 1) for (let j = k * -2; j < 1; j = j + 1) { s = s + 1 / j; break; } return s;`,
  "a negative counter times zero": `let s = 0; for (let k = -2; k < 1; k = k + 1) { let j = k * 0; for (; j < 0; j = j + 1) s = s + 1; s = s + 1 / j; } return s;`,
  "a product of negative numbers": `let s = 0; for (let k = -3; k < 0; k = k + 1) for (let j = k * -4; j < 20; j = j + 3) s = s * 3 % 10007 + 1 / j; return s;`,
  "a product past 2^31": `let n = 0; let s = 0; for (let k = 40000; k < 60000; k = k + 7000) { let j = k * k; for (; j < 3000000000; j = j + k * 10000) { n = n + 1; if (n > 50) break; } s = s + j; } return s + n;`,
  "a fraction as the start": `let s = 0; for (let k = 1; k < 4; k = k + 1) for (let j = k / 2; j < 5; j = j + k) s = s * 3 + j; return s;`,
  "a fraction as the step": `let n = 0; let s = 0; for (let k = 1; k < 4; k = k + 1) for (let j = 0; j < 5; j = j + k / 2) { s = s * 3 + j; n = n + 1; if (n > 50) break; } return s;`,
  "a fraction as the bound": `let s = 0; for (let k = 1; k < 4; k = k + 1) { let j = k; for (; j < 5.5; j = j + k) s = s * 3 + j; s = s * 10 + j; } return s;`,
  "NaN as the bound": `let n = 0; let i = 7; for (; i < NaN; i = i + 1) n = n + 1; return n * 100 + i;`,
  "an infinite bound": `let n = 0; let i = 2147483640; for (; i < Infinity; i = i + 1) { n = n + 1; if (n > 20) break; } return n * 1e10 + i;`,
  "the square of a counter that starts negative": `let n = 0; let i = -30; for (; i * i < 1000; i = i + 1) n = n + 1; for (let j = i * 40000000; j > 0; j = j - 300000000) n = n + 1; return n * 100 + i;`,
  "the square of a counter that crosses 0": `let s = 0; for (let k = 1; k < 4; k = k + 1) { let i = -9; for (; i * i <= 81; i = i + k) s = s * 3 % 100003 + i; let j = 9; for (; 82 > j * j; j = j - k) s = s * 3 % 100003 + j; s = s * 100 + i * 10 + j; } return s;`,
  "the square of a counter that runs down": `let n = 0; let i = 5; for (; i * i < 100; i = i - 3) n = n + 1; return n * 100 + i;`,
  "a square that comes down to its bound": `let n = 0; let i = 20; for (; i * i > 90; i = i - 7) n = n + 1; return n * 100 + i;`,
  "a square that jumps over its bound": `let n = 0; let i = 2000000000; for (; i * i > 90; i = i - 1500000000) { n = n + 1; if (n > 5) break; } return i + n;`,
  "zero times a counter below 0 whose square is bounded": `let s = 0; for (let i = 5; i * i < 100; i = i - 5) for (let j = i * 0; j < 1; j = j + 1) s = s * 3 + (1 / j < 0 ? 1 : 2); return s;`,
  "a square with <= on the right": `let s = 0; let i = 0; for (; 49 >= i * i; i = i + 1) s = s * 3 + i; return s * 100 + i;`,
  "a square below a fraction": `let s = 0; let i = 0; for (; i * i < 30.25; i = i + 1) s = s * 3 + i; return s * 100 + i;`,
  "a square below a negative number": `let n = 0; let i = 5; for (; i * i < -1; i = i + 3) n = n + 1; return n * 100 + i;`,
  "a square past the safe integers": `let n = 0; let i = 94906260; for (; i * i < 9007199254740992; i = i + 1) { n = n + 1; if (n > 60) break; } return n * 1000000000 + i;`,
  "a fraction stored in the body": `let n = 0; for (let i = 0; i < 10; i = i + 1) { n = n * 2 + i; if (i === 4) i = 4.5; } return n;`,
  "a fraction stored in the body that starts an inner counter": `let s = 0; for (let i = 0; i < 10; i = i + 1) { if (i === 4) i = 4.5; for (let j = i; j < 12; j = j + 3) s = s * 3 % 100003 + j; } return s;`,
  "a fraction stored in a switch that starts an inner counter": `let s = 0; for (let k = 0; k < 4; k = k + 1) { let i = 1; if (k > 1) switch (k) { case 2: i = 4.5; break; default: i = 7; } for (let j = i; j < 12; j = j + 3) s = s * 3 % 100003 + j; } return s;`,
  "a number past 2^31 stored in the body": `let n = 0; let i = 1; for (; i < 1000; i = i + 1) { n = n + 1; if (n === 5) i = i + 4000000000; } return n + i;`,
  "a product stored in the body": `let n = 0; let i = 1; for (; i < 1000; i = i + 1) { n = n + i; i = i * 2; } return n * 10000 + i;`,
  "a counter that starts again": `let n = 0; let r = 0; let i = 0; for (; i * i < 100; i = i + 1) { n = n + 1; if (i === 7 && r < 3) { r = r + 1; i = -5; } } return n * 100 + i;`,
  "break and a read behind the loop": `let s = 0; for (let k = 1; k < 9; k = k + 1) { let j = k * k; for (; j < 60; j = j + k) { if (j % 7 === 3) break; s = s + 1; } s = s * 7 % 100003 + j; } return s;`,
  "continue to an outer loop": `let s = 0; outer: for (let k = 1; k < 9; k = k + 1) { for (let j = k * k; j < 60; j = j + k) { if (j % 7 === 3) continue outer; if (j % 5 === 1) continue; s = s * 3 % 100003 + j; } s = s + 1; } return s;`,
  "counters read by a closure": `const a = []; a.push(3); a.push(4); let s = 0; for (let i = 1; i < 4; i = i + 1) for (let j = i * i; j < 12; j = j + i) a.forEach((x) => { s = s * 3 % 100003 + x * j + i; }); return s;`,
  "a counter written by a closure": `let s = 0; for (let i = 1; i < 4; i = i + 1) { let j = i * i; const up = () => { j = j + 0.5; }; for (; j < 12; j = j + i) { s = s * 3 + j; if (s % 2 === 0) up(); } } return s;`,
  "a condition behind the body": `let s = 0; for (let k = 1; k < 5; k = k + 1) { let j = k * 9; do { s = s * 3 % 100003 + j; j = j + k; } while (j < 30); s = s + j; } return s;`,
  "a condition behind the body, past 2^31": `let s = 0; let j = 2147483646; do { s = s + 1; j = j + 2; } while (j < 100); return s * 1e10 + j;`,
  "a condition behind the body that the first round leaves": `let s = 0; let n = 0; for (let k = 0; k < 2; k = k + 1) { let j = k * 2147483646; do { n = n + 1; if (n > k) { j = j + 2; break; } } while (j < 100); s = s * 3 + j; } return s;`,
  "a while loop that steps first": `let s = 0; for (let k = 1; k < 5; k = k + 1) { let j = k; while (j < 30) { j = j + k; if (j % 4 === 2) continue; s = s * 3 % 100003 + j; } s = s + j; } return s;`,
  "a step in the condition": `let s = 0; let j = 2147483640; while ((j = j + 1) < 2147483650) { s = s + 1; if (s > 50) break; } return s * 1e10 + j;`,
  "two steps in one iteration": `let s = 0; let j = 2147483000; while (j < 2147483600) { s = s + 1; j = j + 40; j = j + 40; } return s * 1e10 + j;`,
  "steps in both directions": `let s = 0; let j = 0; let n = 0; while (j < 30) { s = s * 3 % 100003 + j; if (n % 3 === 1) j = j - 1; else j = j + 4; n = n + 1; } return s * 100 + j;`,
  "a loop that never runs": `let s = 0; for (let k = 5; k < 9; k = k + 1) { let j = k * k; for (; j < 3; j = j + k) s = s + 1; s = s * 3 + j; } return s;`,
  "sibling loops of one name": `let s = 0; for (let i = 0; i < 5; i = i + 1) s = s * 3 + i; for (let i = 100; i > 50; i = i - 7) s = s * 3 % 100003 + i; for (let i = 2; i * i < 50; i = i + 1) for (let j = i; j < 9; j = j + i) s = s * 3 % 100003 + j; return s;`,
  "one var in three loops": `var i; var j; let s = 0; for (i = 0; i < 5; i = i + 1) s = s * 3 + i; for (i = 2; i * i < 50; i = i + 1) for (j = i * i; j < 90; j = j + i) s = s * 3 % 100003 + j; for (i = i + 3; i < 20; i = i + 1) s = s * 3 % 100003 + i; return s * 100 + i + j;`,
  "a step behind its loop, in a loop": `let s = 0; let i = 0; for (let k = 0; k < 40; k = k + 1) { for (; i < 10; i = i + 1) s = s + i; i = i + 100000000; s = s * 3 % 1000003 + i; } return s;`,
  "a loop down from an empty length": `const a = []; let s = 0; let i = a.length - 1; for (; i >= 0; i = i - 1) s = s + 1; return s * 10 + i;`,
  "nested loops up to the length of a string": `const t = "a,bc,,d"; let s = 0; for (let i = 0; i < t.length; i = i + 1) { let j = i; for (; j < t.length; j = j + 1) { if (t.charCodeAt(j) === 44) break; s = s * 3 % 100003 + t.charCodeAt(j); } i = j; } return s;`,
  "two counters that need each other": `let i = 1; let j = 1; let n = 0; while (i < 3000000000) { i = i + j; const t = i; i = j; j = t; n = n + 1; if (n > 90) break; } return n * 1e11 + i;`,
  "a counter as an f64 in its loop": `let s = 0; for (let i = 3; i > -4; i = i - 1) for (let j = i; j < 3; j = j + 2) s = s * 3 % 100003 + j % 4 + 1 / (j + 10); return s;`,
  "a value behind a loop that another write can make negative": `let s = 0; let n = 0; let i = -5; while (i < 10) { n = n + 1; if (n > 40) break; if (n % 5 === 4) i = 3; else i = i + 1; for (let j = i * 0; j < 1; j = j + 1) s = s * 3 % 100003 + (1 / j < 0 ? 1 : 2); } return s;`,
  "a counter that starts where a long last step ended": `let s = 0; for (let k = 1; k < 4; k = k + 1) { let j = 2147483640; for (; j < 2147483647; j = j + k) s = s + 1; let m = j; for (; m > 2147483000; m = m - 200) s = s + m % 1000; } return s;`,
  "a counter that starts where a long last step down ended": `let s = 0; for (let k = 1; k < 4; k = k + 1) { let j = -2147483640; for (; j > -2147483648; j = j - k) s = s + 1; let m = j; for (; m < -2147483000; m = m + 200) s = s + m % 1000; } return s;`,
  "a start at the greatest square its bound lets through": `let s = 0; for (let i = 46330; i * i <= 2147488281; i = i + 1) { let j = i * i; for (; j > 2140000000; j = j - 3000000) s = s + 1; s = s * 3 % 100003 + j; } return s;`,
  "counters that take each other's value, one of them a fraction": `let s = 0; let n = 0; let i = 0; let j = 0; while (i < 10) { n = n + 1; if (n > 40) break; if (n % 3 === 1) j = i; i = i + 1; if (n % 7 === 3) i = 2.5; if (n % 4 === 1) i = j; for (let m = j; m < 9; m = m + 1) s = (s * 3 + m) % 100003; } return s * 100 + i;`,
  "a product past 2^31 stored behind the loop": `let s = 0; let j = 0; for (let k = 1; k < 4; k = k + 1) { for (j = 0; j < 10; j = j + 1) s = s + j; j = k * 1000000000; s = s + j / 8; } return s + j;`,
  "a sum past 2^31 that is only compared": `let s = 0; for (let i = 0; i < 1000; i = i + 1) if (i + 2147483000 > 2147483500) s = s + 1; return s;`,
  "a difference that fits, of a sum that does not": `let s = 0; for (let j = 2000000000; j < 2000000010; j = j + 3) for (let i = 0; i < 3; i = i + 1) { if ((i + 2000000000 + 2000000000) - j > 1999999995) s = s + 1; s = s * 3 % 100003; } return s;`,
  "a product of a negative and a positive counter": `let s = 0; for (let i = -60000; i < 10; i = i + 10000) for (let k = 1; k < 50001; k = k + 9999) if (i * k < -2000000000) s = s + 1; return s;`,
};

const RANDOM_FUNCTIONS = 16;

describe.each(TARGETS)("#8667 counters bounded by other counters on %s", (target) => {
  it.each(Object.entries(INTEGER_LOOPS))("needs no f64 for the counters of %s", async (_, body) => {
    const { values, binary } = await runAll(program(body), ["run"], target);
    expect(values).toEqual([expected(program(body))]);
    const module = binaryen.readBinary(binary);
    const [inner] = watFunction(module.emitText(), "run").split("(loop ").at(-1)!.split("(br $");
    module.dispose();
    expect(inner).toMatch(/i32\.(lt|ge)_s/);
    expect(inner).not.toMatch(/f64\.(convert|add|sub|mul|lt|le|ge)|i32\.trunc/);
  });

  it("computes a start from a product and a difference in i32", async () => {
    const source = program(
      `let n = 0; for (let i = 2; i < 40; i = i + 1) for (let j = i * i - i; j < 2000; j = j + i) n = n + 1; return n;`,
    );
    const { values, binary } = await runAll(source, ["run"], target);
    expect(values).toEqual([expected(source)]);
    const module = binaryen.readBinary(binary);
    const text = watFunction(module.emitText(), "run");
    module.dispose();
    expect(text).toMatch(/i32\.mul/);
    expect(text).not.toMatch(/f64\.(mul|sub|lt|ge)/);
  });

  it("compiles a loop that starts behind 1,500 assignments", async () => {
    const source = program(
      `let a = 0; ${"a = a + 1; ".repeat(1500)} let s = 0; for (let j = a; j < 9000; j = j + 1000) s = s + j; return s;`,
    );
    expect((await runAll(source, ["run"], target)).values).toEqual([expected(source)]);
  });

  it(
    "answers what the JS engine does where an int32 and a number part",
    async () => {
      const names = Object.keys(PROGRAMS);
      const source = Object.values(PROGRAMS)
        .map((body, i) => program(body).replace("run", `p${i}`))
        .join("");
      const { values } = await runAll(
        source,
        names.map((_, i) => `p${i}`),
        target,
      );
      const byName = (answers: readonly number[]) => Object.fromEntries(names.map((name, i) => [name, answers[i]]));
      expect(byName(values)).toEqual(byName(names.map((_, i) => expected(source, `p${i}`))));
    },
    MANY_FUNCTIONS_MS,
  );

  it(
    "answers what the JS engine does for random loops",
    async () => {
      const names = Array.from({ length: RANDOM_FUNCTIONS }, (_, seed) => `seed${seed}`);
      const source = names.map((name, seed) => randomCounterFunction(name, seed)).join("");
      const { values } = await runAll(source, names, target);
      expect(values).toEqual(names.map((name) => expected(source, name)));
    },
    MANY_FUNCTIONS_MS,
  );
});
