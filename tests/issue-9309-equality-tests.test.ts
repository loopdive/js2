// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9309: a test whether a variable is equal to a number bounds the variable behind it, as `<` does. */
import { describeIntegerLoops, describeNumberPrograms, type ProgramWithFunctions } from "./helpers/integer-programs.js";

const loop = (body: string): string => `let h = 7; for (let i = 0; i < 64; i++) { ${body} } return h;`;
const DIVISOR = "let d = BYTES[i] & 7;";

const INTEGER_LOOPS: Record<string, string> = {
  "a remainder by what is not 0": loop(`${DIVISOR} if (d !== 0) h = h ^ (i % d);`),
  "a remainder by what is not 0, the other way around": loop(`${DIVISOR} if (0 !== d) h = h ^ (i % d);`),
  "a remainder behind the way out for 0": loop(`${DIVISOR} if (d === 0) continue; h = h ^ (i % d);`),
  "a quotient by what is not 0": loop(`${DIVISOR} if (d != 0) h = h ^ Math.trunc((i * 9) / d);`),
  "a remainder by what is not 0 from below": loop(`${DIVISOR} d = d - 7; if (d !== 0) h = h ^ (i % (0 - d));`),
  "a product of what is equal to a constant": loop(
    "let n = WORDS[i & 15] >>> 0; if (n === 5) h = h ^ (n * 200000000);",
  ),
  "a product of what is equal to a small number": loop(
    "let n = WORDS[i & 15] >>> 0; let m = BYTES[i]; if (n === m) h = h ^ (n * 4000000);",
  ),
};

const PROGRAMS: Record<string, string | ProgramWithFunctions> = {
  "NaN, which is not equal to a number": loop(
    "let f = (i & 1) / (i & 2); if (f !== 0) h = (h * 3 + (f | 0) + 1) % 1000003; if (!(f === 1)) h = (h * 5 + (f !== f ? 2 : 0)) % 1000003;",
  ),
  "a remainder by what is not a number inside the range": loop(
    `${DIVISOR} if (d !== 3) h = (h * 3 + (i % d | 0) + (i % d >= 0 ? 1 : 2)) % 1000003;`,
  ),
  "a remainder by what is not equal to a variable": loop(
    `${DIVISOR} let e = i & 3; if (d !== e) h = (h * 3 + (i % d >= 0 ? 1 : 2)) % 1000003;`,
  ),
  "the bounds of what is equal to a variable": loop(
    "let a = i & 15; let b = (i >> 2) + 4; if (a === b) h = (h * 3 + (a > 3 ? 1 : 0) + (a > 4 ? 2 : 0) + (a < 15 ? 4 : 0) + (a < 14 ? 8 : 0)) % 1000003;",
  ),
  "the bounds of what is not equal to an end": loop(
    "let a = i & 3; if (a !== 3) h = (h * 3 + (a > 1 ? 1 : 0) + (a < 2 ? 2 : 0)) % 1000003; if (a !== 0) h = (h * 5 + (a < 2 ? 1 : 0) + (a > 2 ? 2 : 0)) % 1000003;",
  ),
  "a test that decides the next one": loop(
    "let a = i & 3; if (a !== 0) { if (a !== 3) { if (a !== 1) h = (h * 3 + a) % 1000003; else h = h + 2; } else h = h + 5; }",
  ),
  "a zero with a sign that is equal to 0": loop(
    "let z = (i - 20) % 4; if (z === 0) h = (h * 3 + (1 / z < 0 ? 1 : 2)) % 1000003; else h = (h + 6 / z) % 1000003;",
  ),
  "a square that is not a number": loop(
    "let a = (i & 7) - 3; if (a * a !== 9) h = (h * 3 + a + 5) % 1000003; if (a * a === 4) h = (h * 5 + a + 5 + (a < 2 ? 1 : 0)) % 1000003; if (a * a !== 0) h = (h * 7 + (5 % a >= 0 ? 1 : 2)) % 1000003;",
  ),
  "a uint32 and the int32 of its bits": loop(
    "let w = WORDS[i & 15] >>> 0; if ((w | 0) !== -1) h = (h * 3 + (w > 2147483647 ? 1 : 2)) % 1000003; if (w !== 0) h = (h * 5 + (77 % w >= 0 ? 1 : 2)) % 1000003;",
  ),
  "what is equal to a fraction": loop(
    "let a = i & 3; if (a === 1.5) h = h + 1000; if (a !== 2.5) h = (h * 3 + a) % 1000003;",
  ),
  "a variable that is written behind its test": loop(
    `${DIVISOR} const isDivisor = d !== 0; d = d - 1; if (isDivisor) h = (h * 3 + (i % d >= 0 ? 1 : 2)) % 1000003;`,
  ),
  "a position in a ring": [
    "const RING = 11;",
    loop("position = position + 1; if (position === RING) position = 0; h = (h * 31 + BYTES[position]) % 1000003;"),
  ],
  "a counter that passes the number it must not be": loop(
    "let j = 0; while (j !== 7) { j = j + 2; if (j > 40) break; } h = (h * 3 + j) % 1000003;",
  ),
};

describeIntegerLoops("#9309 variables that are equal to a number or not", INTEGER_LOOPS);
describeNumberPrograms("#9309 answers what the JS engine does", PROGRAMS);
describeNumberPrograms("#9309 answers what the JS engine does for the loops above", INTEGER_LOOPS);
