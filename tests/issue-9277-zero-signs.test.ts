// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9277: an integer that may be `-0` is computed as an integer where nobody can tell that from `0`. */
import { describe, expect, it } from "vitest";
import {
  describeIntegerLoops,
  describeNumberPrograms,
  loopOf,
  type ProgramWithFunctions,
} from "./helpers/integer-programs.js";

const loop = (body: string, passes = 40): string => `for (let i = 0; i < ${passes}; i++) { ${body} }`;
/** Whether the number is `-0`, in a way that only this asks. */
const IS_NEGATIVE = "function isNegative(x) { return x === 0 && 1 / x < 0 ? 1 : 0; }";
const MIX = "function mix(h, x) { return (h * 31 + x) % 1009; }";

const INTEGER: Record<string, string> = {
  "a checksum of numbers below zero": `let h = 7; ${loop("h = (h * 31 + i - 20) % 1009;")} return h >>> 0;`,
  "a product that can be -0": `${loop("INTS[i & 15] = (i & 3) * (i - 20);")} return INTS[3];`,
  "a truncated quotient below zero": `${loop("INTS[i & 15] = Math.trunc((i - 20) / 3) + 1;")} return INTS[3];`,
  "a quotient below zero cut by | 0": `${loop("INTS[i & 15] = (((i - 20) / 3) | 0) * 7 + i;")} return INTS[3];`,
};

/** The remainder is an integer; what stands around it has no form as one yet. */
const REMAINDERS: Record<string, string> = {
  "a checksum in a global": `seed = 7; ${loop("seed = (seed * 31 + i - 20) % 1009;")} return seed | 0;`,
  "the smaller of two": `${loop("INTS[i & 15] = Math.min((i - 20) % 7, i) + 1;")} return INTS[3];`,
  "a negated remainder": `${loop("INTS[i & 15] = -((i - 20) % 7);")} return INTS[3];`,
};

const NUMBERS: Record<string, string> = {
  "a remainder that is answered": `let h = 0; ${loop("h = (i - 20) % 4;", 17)} return h;`,
  "a remainder that is divided by": `let n = 0; ${loop("n += 1 / ((i - 20) % 4) < 0 ? 1 : 0;")} return n;`,
  "a remainder in an array of numbers": `const F = new Float64Array(4); let n = 0; ${loop("F[i & 3] = (i - 20) % 4;")} return 1 / F[0];`,
};

/** Tells the zeros of one expression over a remainder `z`, and of nothing else. */
const telling = (expression: string): ProgramWithFunctions => [
  IS_NEGATIVE,
  `let n = 0; ${loop(`const z = (i - 20) % 4; n = n * 2 % 1000003 + isNegative(${expression});`)} return n;`,
];
/** Not made part of their callers. */
const FLIP = "function flip(x, d) { if (d <= 0) return x; const y = flip(x * 3, d - 1); return d > 90 ? 1 : y; }";
const LEAVE =
  "function leave(x, d) { if (d > 0) { if (x > 500) return 1; return leave(x * 3, d - 1); } for (let j = 0; j < 3; j++) { if (j === 1) return x; } return 2; }";

const TELLING = [
  "-z",
  "Math.sqrt(z)",
  "Math.floor(z)",
  "Math.ceil(z)",
  "Math.trunc(z)",
  "z * 3",
  "3 * z",
  "z / 3",
  "z + z",
  "z - 0",
  "0 - z",
  "z + 0",
  "z + -0",
  "z + ZEROS[1]",
  "i & 1 ? 1 : z",
  "Math.min(z, 5)",
  "Math.max(z, -0)",
  "((i - 20) % 8) % 4",
  "(i / 2 - 10) % 4",
  "-(i & 3)",
  "(i & 1) * -5",
  "Math.trunc((i - 20) / 30)",
];

const PROGRAMS: Record<string, string | ProgramWithFunctions> = {
  ...Object.fromEntries(TELLING.map((expression) => [`the sign of ${expression}`, telling(expression)])),
  "a global that is told later": [IS_NEGATIVE, `${loop("position = (i - 20) % 4;", 17)} return isNegative(position);`],
  "a buffer that is told later": [
    `${IS_NEGATIVE} const FLOATS = new Float64Array(8);`,
    `${loop("FLOATS[i & 7] = (i - 20) % 4;", 20)} return isNegative(FLOATS[0]);`,
  ],
  "a signed zero handed through a recursive call, a global and a buffer": [
    `${IS_NEGATIVE} ${FLIP}
     function readSaved() { return isNegative(savedZeros[0]); }
     function save(x) { position = flip(x, 2); savedZeros[0] = position; }
     const savedZeros = new Float64Array(1);`,
    `let n = 0; ${loop("save((i - 20) % 4); n = (n * 2 + readSaved()) | 0;", 21)} return n;`,
  ],
  "a parameter and a result": [
    `${IS_NEGATIVE} ${FLIP}`,
    `let n = 0; ${loop("n = n * 2 % 1000003 + isNegative(flip((i - 20) % 4, 3));")} return n;`,
  ],
  "a result from inside a loop": [
    `${IS_NEGATIVE} ${LEAVE}`,
    `let n = 0; ${loop("n = n * 2 % 1000003 + isNegative(leave((i - 20) % 4, 2));")} return n;`,
  ],
  "a constant": [IS_NEGATIVE, `let z = 1; ${loop("z = i & 1 ? -0 : 3;")} return isNegative(z);`],
  "elements of an array": [
    `${IS_NEGATIVE} const KEPT = [];`,
    `${loop("KEPT.push((i - 20) % 4);")} return isNegative(KEPT[8]) * 2 + isNegative(KEPT[20]);`,
  ],
  "floored quotients below zero": `let n = 0; ${loop("n = n * 3 % 1000003 + Math.floor((i - 20) / 7);")} return n;`,
  "a floored quotient below zero in an array of integers": `${loop("INTS[i & 15] = Math.floor((i - 20) / 7);", 16)} return INTS[3];`,
  "the bounds of a remainder below zero": `let n = 0; ${loop("const r = (i - 20) % 8; n = n * 3 % 1000003 + (r > -7 ? 1 : 0) + (r < -6 ? 2 : 0) + (r < 0 ? 5 : 0);")} return n;`,
  "a quotient past int32 cut by | 0": `let n = 0; ${loop("const q = ((i - 20) * 4294967296 / 3) | 0; n = (n * 3 + (q > 2147483647 ? 1 : 0) + (q < -2147483648 ? 1 : 0) + q % 1000) % 1000003;")} return n;`,
  "a checksum in a function": [MIX, `let h = 7; ${loop("h = mix(h, i - 20);")} return h >>> 0;`],
  "one call of two that tells": [
    MIX + IS_NEGATIVE,
    `let h = 7; ${loop("h = mix(h, i - 20);")} return (h >>> 0) * 2 + isNegative(mix(-1, 31));`,
  ],
  "a variable that is one of two": [
    IS_NEGATIVE,
    `let n = 0; ${loop("let z = 0; if (i & 1) z = (i - 21) % 4; const w = i & 2 ? z : 1; n = n * 2 % 1000003 + isNegative(z) + isNegative(w) * 3;")} return n;`,
  ],
  "a function that Math answers for": `let n = 0; ${loop("const z = (i - 20) % 4; n += Math.atan2(z, -1) < 0 ? 1 : 0; n += Object.is(z, -0) ? 100 : 0;")} return n;`,
  "a value in an object": `let n = 0; ${loop("const box = { z: (i - 20) % 4 }; n += 1 / box.z < 0 ? 1 : 0;")} return n;`,
  "the sign of another number": `let n = 0; ${loop("const z = (i - 20) % 4; n += (5 % (i + 1)) * (1 / (z || -0) < 0 ? 1 : 2);")} return n;`,
  "remainders by divisors that vary": `let n = 0; ${loop("n = (n + ((i - 20) % ((i & 7) + 1)) * 3) | 0; INTS[i & 15] = Math.trunc((i - 20) / ((i & 7) + 1));")} return n * 10 + INTS[3];`,
  "the bounds of a negated number": `let n = 0; ${loop("const m = -(i - 5); n = n * 3 % 1000003 + (m > 4 ? 1 : 0) + (m < -33 ? 2 : 0) + (m | 0);")} return n | 0;`,
  "a quotient by 0 cut by | 0": `let n = 0; ${loop("n = (n + (((i - 20) / (i & 1)) | 0)) | 0;")} return n;`,
};

describeIntegerLoops("#9277 zeros that nobody tells apart", INTEGER);

describe("#9277 remainders", () => {
  it.each(Object.entries(REMAINDERS))("%s", (_, body) => expect(loopOf(body)).toContain("i32.rem_s"));
});

describe("#9277 what stays an f64", () => {
  it.each(Object.entries(NUMBERS))("%s", (_, body) => expect(loopOf(body)).toContain("f64.copysign"));
});

describeNumberPrograms("#9277 answers what the JS engine does", PROGRAMS);
describeNumberPrograms("#9277 answers what the JS engine does for the loops above", {
  ...INTEGER,
  ...REMAINDERS,
  ...NUMBERS,
});
