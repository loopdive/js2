// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9320: `-x`, `Math.abs`, `Math.min` and `Math.max` of integers are computed as integers. */
import { expect, it } from "vitest";
import { numberChoiceOf } from "../src/ir/analysis/number-choices.js";
import { asValueId, type IrInstr } from "../src/ir/core/nodes.js";
import { definitionsIn } from "../src/ir/packed/definitions.js";
import {
  describeIntegerLoops,
  describeNumberPrograms,
  loopOf,
  type ProgramWithFunctions,
} from "./helpers/integer-programs.js";
import { bin, F64, fn, num } from "./helpers/slot-ir.js";

const loop = (body: string, passes = 64): string => `for (let i = 0; i < ${passes}; i++) { ${body} }`;
const checksum = (term: string): string =>
  `let h = 7; ${loop(`const v = INTS[i & 15] % 1000; h = (h * 3 + ${term}) % 65521;`)} return h | 0;`;

const INTEGER_LOOPS: Record<string, string> = {
  "a negation": checksum("-v"),
  "a negation as an index": `let h = 7; ${loop("const d = i - 63; h = (h * 3 + BYTES[-d]) | 0;")} return h;`,
  "a magnitude": checksum("Math.abs(v)"),
  "the smaller of two": checksum("Math.min(v, i)"),
  "the greater of two": checksum("Math.max(v, 3)"),
  "the smallest and the greatest of three": checksum("Math.min(v, i, 9) + Math.max(-5, v, i)"),
  "a product of a number between two bounds": `let h = 7; ${loop("const c = Math.max(0, Math.min(255, INTS[i & 15])); h = (h + c * c * c) | 0;")} return h;`,
  "a magnitude whose sign somebody asks for": `let h = 7; let p = 5; ${loop("p = p * (INTS[i & 15] > 0 ? -1 : 1); h = (h + p) | 0;")} return h + 1 / Math.abs(p);`,
  "a negation past int32": `let h = 7; ${loop("const v = WORDS[i & 15]; h = (h + (-v | 0)) | 0;")} return h;`,
  "a number between two bounds": checksum("Math.max(0, Math.min(255, v))"),
};

const PROGRAMS: Record<string, string | ProgramWithFunctions> = {
  "zeros with a sign": [
    "function sign(x) { return 1 / x > 0 ? 1 : 2; }",
    `let h = 7; ${loop("const v = i - 3; for (const x of [-v, Math.min(-v, v), Math.abs(-v), Math.max(-v, v), Math.max(-0, v & 0), Math.max(v & 0, -0), Math.min(v & 0, -0), Math.min(-0, v & 0)]) h = (h * 3 + sign(x)) % 65521;", 7)} return h;`,
  ],
  "a zero with a sign beside an integer": [
    "function sign(x) { return 1 / x > 0 ? 1 : 2; }",
    `let h = 7; ${loop("const v = i & 0; h = (h * 9 + sign(Math.max(v, -0)) + sign(Math.max(-0, v)) * 3) % 65521;", 7)} return h;`,
  ],
  "the bounds of int32": `let h = 0; ${loop("const v = INTS[i] | (i === 3 ? -2147483648 : 0); h = h * 3 % 1000003 + -v + Math.abs(v) + Math.min(v, -2147483648) + Math.max(v, 2147483647);", 16)} return h;`,
  "the word of a negation past int32": `let h = 7; ${loop("const v = WORDS[i & 15]; h = (h * 3 + (-v | 0) + (Math.abs(-v) | 0)) | 0;")} return h;`,
  "elements that may be missing": `let h = 7; ${loop("const a = Math.min(INTS[i], 5); const b = -INTS[i]; const c = Math.abs(BYTES[i * 2]); h = (h * 3 + (a === a ? a : 1) + (b === b ? b : 2) + (c === c ? c : 3)) % 65521;")} return h;`,
  "a tested magnitude that is returned": [
    "function size(v) { const m = Math.abs(v); if (m > 0) INTS[1] = m & 7; return m; }",
    `let h = 7; ${loop("h = (h * 3 + size(i - 30)) % 65521;")} return h;`,
  ],
  fractions: `let h = 7; ${loop("const v = i / 4 - 5; h = h * 0.5 + -v + Math.abs(v) + Math.min(v, 1) + Math.max(v, i);")} return h;`,
  "the truth of a number": `let h = 7; ${loop("const v = INTS[i & 15] % 3; const m = Math.abs(v); h = (h * 3 + (v ? 1 : 2) + (m > 0 ? 4 : 5) + m) % 65521;")} return h;`,
  "functions that get integers": [
    "function clamp(v, low, high) { return Math.max(low, Math.min(high, v)); } function away(v) { return v < 0 ? -v : Math.abs(v); }",
    `let h = 7; ${loop("h = (h * 3 + clamp(i - 20, -5, 25) + away(i - 9)) % 65521;")} return h;`,
  ],
};

describeIntegerLoops("#9320 methods of integers", INTEGER_LOOPS);

it("#9320 a choice is an extreme only where it answers what it compares", () => {
  const choice = (condition: number, whenTrue: number, whenFalse: number) => {
    const select = { kind: "select", condition, whenTrue, whenFalse, result: 8, resultType: F64 };
    const compared = [bin(3, "i32.lt_s", 1, 2), num(4, 0), bin(5, "i32.gt_s", 1, 4), bin(6, "i32.sub", 4, 1)];
    return numberChoiceOf(asValueId(8), definitionsIn(fn([...compared, select as unknown as IrInstr])));
  };
  expect(choice(3, 1, 2)).toEqual({ kind: "extreme", id: "math.min" });
  expect(choice(5, 1, 6)).toEqual({ kind: "magnitude", of: 1 });
  expect([choice(3, 2, 1), choice(3, 7, 2), choice(3, 1, 7), choice(5, 1, 2), choice(5, 7, 6)]).toEqual(
    Array(5).fill(undefined),
  );
});

it("#9320 the truth of a number stays one test", () => {
  const ir = loopOf(`let h = 7; ${loop("h = (h * 3 + (INTS[i & 15] ? 1 : 2)) | 0;")} return h;`);
  expect(ir).not.toContain("select");
});

describeNumberPrograms("#9320 answers what the JS engine does", PROGRAMS);
describeNumberPrograms("#9320 answers what the JS engine does for the loops above", INTEGER_LOOPS);
