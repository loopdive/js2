// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9224: `a % b` and a rounded `a / b` of integers are computed as integers, and so is what follows from them. */
import { describe, expect, it } from "vitest";
import {
  describeIntegerLoops,
  describeNumberPrograms,
  loopOf,
  type ProgramWithFunctions,
} from "./helpers/integer-programs.js";

const loop = (body: string, passes = 40): string => `for (let i = 0; i < ${passes}; i++) { ${body} }`;

const INTEGER: Record<string, string> = {
  "a remainder as an index and an element": `${loop("INTS[(i * 7 + 3) % 16] = (i * 31) % 59;")} return INTS[3];`,
  "a truncated quotient": `${loop("INTS[Math.trunc(i / 3)] = i;")} return INTS[3];`,
  "a floored quotient": `${loop("INTS[Math.floor(i / 3)] = i;")} return INTS[3];`,
  "a remainder and a quotient of one another": `${loop("INTS[Math.trunc((i * 5 % 48) / 3) % 16] = i % 7 + 1;")} return INTS[3];`,
  "a divisor that varies": `${loop("INTS[i % (i % 5 + 1)] = Math.trunc(i / (i % 3 + 1));")} return INTS[3];`,
  "a sum of a remainder and a constant": `${loop("BYTES[16 + (i * 71) % 40] = i;")} return BYTES[20];`,
  "a remainder that bounds a branch": `let n = 0; ${loop("if ((i * 47) % 59 < 20) n = (n + 1) | 0;")} return n;`,
  "a quotient that a bitwise operator rounds": `${loop("INTS[(i / (i % 3 + 1)) & 15] = i;")} return INTS[3];`,
  "a sum past int32": `let n = 1; ${loop("n = (n * 65599 + i) % 16777213;")} return n;`,
};

const NUMBERS: Record<string, string> = {
  "a dividend that can be negative": `let n = 0; ${loop("n += ((i - 20) % 4) * 3;")} return n;`,
  "a truncated quotient that can be -0": `let n = 0; ${loop("n += Math.trunc((i - 20) / 4) * 3;")} return n;`,
  "a rounded-up quotient that can be -0": `let n = 0; ${loop("n += Math.ceil((i - 20) / 4) * 3;")} return n;`,
  "a divisor that can be 0": `let n = 0; ${loop("n += i % (i & 3) > 0 ? 1 : 2; n += Math.trunc(i / (i & 3)) >= 0 ? 10 : 20;")} return n;`,
  "a divisor that is negative": `let n = 0; ${loop("n += Math.trunc(i / -3) * 3 + (i % -3);")} return n;`,
  "a fraction as an operand": `let n = 0; ${loop("n += (i + 0.5) % 3 + Math.trunc(i / 2.5) + i % 0.3;")} return n;`,
  "an element that may be missing": `let n = 0; ${loop("const e = INTS[i] % 7; const q = Math.trunc(INTS[i] / 7); n += (e === e ? 1 : 100) + (q === q ? 1000 : 100000);")} return n;`,
};

const PROGRAMS: Record<string, string | ProgramWithFunctions> = {
  "functions that divide": [
    "function quot(a, b) { return Math.trunc(a / b); } function rem(a, b) { return a % b; }",
    `let n = 0; ${loop("n = (n * 31 + quot(i * 97, i % 7 + 1) + rem(i * 89, 11)) % 1000003;")} return n;`,
  ],
  "functions that get integers and fractions": [
    "function quot(a, b) { return Math.trunc(a / b); } function rem(a, b) { return a % b; }",
    `let n = 0; ${loop("n = n + quot(i, 3) + rem(i, 5);")} return n + quot(7.5, 2) + rem(7.5, 2) + 1 / quot(-1, 3) + 1 / rem(-4, 2);`,
  ],
  "a function that returns a magnitude": [
    "let sum = 1; function size(a) { if (a !== 0) sum = (sum + 100 % a) % 1009; return Math.abs(a); }",
    `sum = 1; ${loop("sum += size(i - 2);", 9)} return sum;`,
  ],
  "a divisor of 1": `let n = 0; ${loop("n += i % 1 + Math.trunc(i / 1) + Math.floor(i / 1) + ((i / 1) | 0);")} return n;`,
  "a dividend below the divisor": `let n = 0; ${loop("n += i % 1000 + Math.trunc(i / 1000) + i % 4294967296;")} return n;`,
  "the bounds of int32": `let n = 0; for (let i = 2147483600; i < 2147483647; i++) n = (n + i % 2147483647 + Math.trunc(i / 2147483647) + i % 65537 + Math.floor((i + 1) / 2)) % 9973; return n;`,
  "integers up to 2 ** 53": `let n = 0; for (let i = 9007199254740900; i < 9007199254740991; i++) n = (n + i % 1000 + Math.trunc(i / 3) % 1000 + Math.floor(i / 9007199254740991)) % 9973; return n;`,
  "a floored quotient below zero": `let n = 0; for (let i = -20; i < 20; i++) n = n * 3 % 1000003 + Math.floor(i / 7) + ((i / 7) | 0) * 5; return n;`,
  "the bounds of a floored quotient with divisors that vary": `let n = 0; for (let i = -20; i < -3; i++) { const q = Math.floor(i / ((i & 7) + 1)); n = n * 3 % 1000003 + (q > -3 ? 1 : 0) + (q < -4 ? 2 : 0) + (q * 5 | 0); } return n;`,
  "the bounds of a remainder with divisors that vary": `let n = 0; ${loop("const r = (i * 13) % ((i & 7) + 1); n = n * 3 % 1000003 + (r > 3 ? 1 : 0) + r;")} return n;`,
  "-0 from a division, multiplied by an integer": `let n = 0; for (let i = 1; i < 30; i++) n += [Math.trunc((i - 20) / 64) * i, ((i - 20) % 4) * i, ((i - 20) % 1) * i].filter((x) => Object.is(x, -0)).length; return n;`,
  "the bounds of a remainder with divisors below zero": `let n = 0; ${loop("const r = i % ((i & 3) - 4); n = n * 3 % 1000003 + (r > 1 ? 1 : 0) + r;")} return n;`,
  "a remainder next to its divisor": `let n = 0; ${loop("if (i % 7 < 6) n++; if (i % 7 >= 6) n += 100; if (Math.trunc(i / 7) >= 5) n += 10000;")} return n;`,
  "a remainder past int32": `let n = 0; for (let i = 0; i < 8; i++) n += ((WORDS[i] * 3) % 4294967296) + ((WORDS[i] * 5) % 8589934592); return n;`,
  "methods of Math": `let n = 0; ${loop("n += Math.abs(i - 20) + Math.ceil((i - 20) / 3) * 5 + Math.floor((i - 20) / 3) * 7 + Math.sqrt(i) + 1 / Math.ceil((i - 20) / 64);", 21)} return n;`,
  "a missing element in a sum past int32": `let n = 0; ${loop("const r = (INTS[i] * 3 + 7000000000) % 1000; n += r === r ? r : 5;")} return n;`,
  "a remainder past int32 that is always 0": `let n = 0; ${loop("n += (i * 4294967296) % 1 + ((i * 4294967296) % 1) * i + i;")} return n;`,
  "a divisor of 0 behind a bitwise operator": `let n = 0; ${loop("n = (n + ((i / (i & 3)) | 0) + ((i % (i & 3)) | 0) * 7 + (INTS[i % (i & 3)] === undefined ? 100 : 200)) | 0;")} return n;`,
  "a sum with a remainder that is -0": `let n = 0; for (let i = -9; i < 9; i++) { const r = i % 3; n += 1 / (r + 0) === Infinity ? 1 : 0; n += 1 / r === -Infinity ? 100 : 0; } return n;`,
  "a test in front of a division that it guards": `let n = 0; let zero = 5; let three = 5; if (INTS[3] !== 3) { zero = INTS[0] & 7; three = INTS[1] & 3; } ${loop("if (zero > 0) n += Math.trunc(i / zero) + i % zero + ((i / zero) | 0); if (three > 0) n += Math.trunc(i / three) + i % three + ((i / three) | 0);")} return n;`,
  "a guarded division in a loop that never tests true": `let n = 0; let none = 0; if (INTS[3] > 3) none = INTS[8] & 7; ${loop("if (none > 0) { INTS[i % none] = 1; INTS[Math.trunc(7 / none)] = 2; } n++;")} return n;`,
  "a division behind a test that leaves the loop": `let n = 0; let none = 0; if (INTS[3] > 3) none = INTS[8] & 7; ${loop("n++; if (none < 1) break; n += Math.trunc(77 / none) + 77 % none;")} return n;`,
  "a uint32": `let n = 0; for (let i = 0; i < 16; i++) n = (n + WORDS[i] % 1000 + Math.trunc(WORDS[i] / 1000) % 77 + ((WORDS[i] / 3) | 0) % 5) % 100003; return n;`,
  "operators on a remainder": `let n = 0; ${loop("const r = i % 6; n += -r + Math.sqrt(r) + Math.abs(r - 3) + Math.ceil(r / 2) + (r ? 7 : 8) + 1 / (r + 1);")} return n;`,
  "a counter with a remainder that comes from the loop": `let at = 5; let n = 0; ${loop("at = (at + 15) % 16; n = (n + INTS[at] % 1000) % 9973;")} return n * 100 + at;`,
};

describeIntegerLoops("#9224 divisions of integers", INTEGER);

it("#9224 a sum past int32 is an i64, and its remainder an i32 again", () => {
  const ir = loopOf(INTEGER["a sum past int32"]!);
  expect(ir).toContain("i64.rem_s");
  expect(ir).toContain("i32.wrap_i64");
  expect(ir).not.toContain("i32.trunc");
});

it("#9224 a division that its test guards stays behind the test", () => {
  const ir = loopOf(
    `let none = 0; if (INTS[3] > 3) none = INTS[4] & 7; ${loop("if (none > 0) INTS[Math.trunc(7 / none)] = i;")} return 0;`,
  );
  expect(ir).toContain("i32.div_s");
});

describe("#9224 what stays an f64", () => {
  it.each(Object.entries(NUMBERS))("%s", (_, body) => expect(loopOf(body)).toMatch(/f64\.(copysign|trunc|ceil)/));
});

describeNumberPrograms("#9224 answers what the JS engine does", PROGRAMS);
describeNumberPrograms("#9224 answers what the JS engine does for the loops above", { ...INTEGER, ...NUMBERS });
