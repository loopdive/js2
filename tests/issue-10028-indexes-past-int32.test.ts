// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10028: a number that only makes an index is computed as an i64 although f64 rounds it, as `y * width + x` of three
 * int32, as long as no rounding moves it to or from a place of an array.
 */
import { describe, expect, it } from "vitest";
import { describeIntegerLoops, describeNumberPrograms, loopOf } from "./helpers/integer-programs.js";

const INDEXES: Record<string, string> = {
  "a place in a grid whose width no constant gives":
    "const w = INTS[3] | 0; const y = INTS[0] | 0; let n = 0; for (let i = 0; i < 16; i++) n = (n + (INTS[y * w + i] | 0)) | 0; return n;",
  "a place whose factors change":
    "let n = 0; for (let i = 0; i < 16; i++) { const y = WORDS[i & 3] | 0; const w = WORDS[i & 1] | 0; n = (n + (INTS[y * w + i] | 0)) | 0; } return n;",
  "a store to such a place":
    "let n = 0; for (let i = 0; i < 16; i++) { const y = WORDS[i & 3] | 0; const w = WORDS[i & 1] | 0; INTS[y * w + i] = i; n = (n + w) | 0; } return n;",
};

/** Factors whose products f64 rounds, holds and gives a place in an array. */
const FACTORS = "[0, 1, -1, 3, -4, 94906267, 134217728, 134217729, 134217730, 2147483647, -2147483648]";
const placeOf = (index: string): string =>
  `{ const s = INTS[${index}]; n = (n * 3 + (s === undefined ? 1 : s)) % 1000003; }`;
/** `a`, `b` and `c` take each of the factors, and `d` goes with them. */
const eachFactor = (body: string): string =>
  `const f = new Int32Array(${FACTORS}); let n = 0; for (let i = 0; i < 1331; i++) { const a = f[i % 11] | 0; const b = f[((i / 11) | 0) % 11] | 0; const c = f[(i / 121) | 0] | 0; const d = (b + 1) | 0; ${body} } return n;`;

/** `a`, `b`, `c` and `d` are the numbers in the first pass, which are out of the loop's sight. */
const firstPass = (kind: string, numbers: string, index: string): string =>
  `const f = new ${kind}([${numbers}]); let n = 0; for (let i = 0; i < 4; i++) { const a = f[i]; const b = f[(i + 1) & 3]; const c = f[(i + 2) & 3]; const d = f[(i + 3) & 3]; ${placeOf(index)} } return n;`;

const NUMBERS: Record<string, string> = {
  // 2 ** 53 + 13 less 2 ** 53 - 1: place 14, which f64 rounds to 13.
  "a rounded product less a number as large": firstPass(
    "Int32Array",
    "75628617, 119097765, 134217727, 67108863",
    "(a & 268435455) * (b & 268435455) - ((c & 134217727) * 67108864 + (d & 67108863))",
  ),
  // 2 ** 64 + 4: an i64 holds 4.
  "a sum that an i64 cannot hold": firstPass(
    "Uint32Array",
    "4294967295, 4294967295, 4294967295, 5",
    "(a >>> 0) * (b >>> 0) + ((c >>> 0) * 2 + d)",
  ),
  "a product that is compared too": eachFactor(`const at = a * b; ${placeOf("at")} if (at > c) n = n + 1;`),
};

const PROGRAMS: Record<string, string> = {
  "a product and a sum of three": placeOf("a * b + c"),
  "a product less a number": placeOf("a * b - c"),
  "a sum of two products": placeOf("a * b + c * d"),
  "a difference of two products": placeOf("(a & 268435455) * (b & 268435455) - (c & 268435455) * (d & 268435455)"),
  "a rounded product times 0 and more": placeOf("((a & 268435455) * (b & 268435455) + 1) * (c & 15)"),
  "a store and a read": "INTS[a * b + c] = i; " + placeOf("c * a + b"),
  "a place that is read twice": `const at = a * b + c; ${placeOf("at")} ${placeOf("at + 1")}`,
  "a place in bytes": "const s = BYTES[a * b + c]; n = (n * 3 + (s === undefined ? 1 : s)) % 1000003;",
};

describeIntegerLoops("#10028 indexes past int32", INDEXES);

describe("#10028 what stays an f64", () => {
  it.each(Object.entries(NUMBERS))("%s", (_, body) => {
    expect(loopOf(body)).not.toContain("i64.mul");
  });
});

describeNumberPrograms("#10028 the places that the JS engine finds", {
  ...INDEXES,
  ...NUMBERS,
  ...Object.fromEntries(Object.entries(PROGRAMS).map(([name, body]) => [name, eachFactor(body)])),
});
