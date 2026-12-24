// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9055: an array literal of numbers that never leaves its function lies at a fixed place, where one at a time is enough. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { describeNumberPrograms, type ProgramWithFunctions } from "./helpers/integer-programs.js";

const LOOP = "for (let k = 0; k < 6; k++)";

/** The literal of each program needs one place. */
const STATIC: Record<string, ProgramWithFunctions> = {
  "an array of the function": [
    "",
    `const a = [1, 2, 3]; ${LOOP} for (let i = 0; i < 3; i++) a[i] = a[i] * 2 + k; return a[0] * 100 + a[1] * 10 + a[2];`,
  ],
  "an array of each pass": [
    "",
    `let s = 1; ${LOOP} { const a = [k * 0.5, k]; a[1] = a[1] + a[0]; s = s * 2 + a[1]; } return s;`,
  ],
  "the length": [
    "",
    "const a = [4, 5, 6]; let s = 0; for (let i = 0; i < a.length; i++) s = s + a[i]; return s * a.length;",
  ],
  "a branch and a loop around the uses": [
    "",
    `let s = 0; const a = [1, 2]; ${LOOP} { if (k & 1) a[0] = a[0] + k; else { a[1] = a[1] * 2; s = s + a[0]; } } return s + a[1];`,
  ],
  "a call of a function that calls others": [
    "function twice(n) { return n * 2; } function more(n) { return twice(n) + twice(n + 1); }",
    `let s = 0; ${LOOP} { const a = [k, 1]; a[1] = more(a[0] * 1); s = s + a[0] * a[1]; } return s;`,
  ],
  "a function that calls itself before the literal": [
    "function sum(n) { let below = 1; if (n > 0) below = sum(n - 1); const a = [n, below]; a[0] = a[0] + 1; return a[0] * a[1]; }",
    "return sum(5);",
  ],
  "a function that calls itself behind the last use": [
    "function sum(n) { const a = [n, n + 1]; a[0] = a[0] * a[1]; const own = a[0] * 1; let below = 0; if (n > 0) below = sum(n - 1); return own + below; }",
    "return sum(5);",
  ],
  "constants in a function that calls itself": [
    "function sum(n) { const w = [0.5, -0, 2]; let below = 0; if (n > 0) below = sum(n - 1); return below * w[0] + w[2] * n + (1 / w[1] < 0 ? 1 : 0); }",
    "return sum(6);",
  ],
};

/** The literal of each program makes arrays that are in use at the same time, or that leave the function. */
const ON_THE_HEAP: Record<string, ProgramWithFunctions> = {
  "a function that calls itself": [
    "function tree(n) { const a = [n, n - 1, 0]; if (n > 0) a[2] = tree(n - 1); return a[0] * 3 + a[1] + a[2]; }",
    "return tree(5);",
  ],
  "functions that call each other": [
    "function even(n) { const a = [n, 1]; if (n > 0) a[1] = odd(n - 1); return a[0] * 3 + a[1]; } function odd(n) { if (n > 0) return even(n - 1) * 2; return 1; }",
    "return even(6);",
  ],
  "a conversion that runs the function": [
    "function own(n) { const a = [n, 1]; const o = { valueOf() { return n > 0 ? own(n - 1) : 2; } }; a[1] = +o; return a[0] * 10 + a[1]; }",
    "return own(4);",
  ],
};

const programOf = ([functions, body]: ProgramWithFunctions): string => `${functions} export function run() { ${body} }`;
const buffersIn = (program: ProgramWithFunctions): number =>
  new Set(annotateIr("main.js", programOf(program)).match(/buffer=\{"[^"]*"/g)).size;

describe("#9055 an array literal of numbers", () => {
  it.each(Object.entries(STATIC))("is a buffer for %s", (_, program) => {
    expect(annotateIr("main.js", programOf(program))).not.toContain("vec.");
    expect(buffersIn(program)).toBe(1);
  });

  it.each(Object.entries(ON_THE_HEAP))("stays an array for %s", (_, program) => {
    expect(annotateIr("main.js", programOf(program))).toContain("vec.new_fixed");
    expect(buffersIn(program)).toBe(0);
  });

  it("is written once where nothing else writes to it", () => {
    const ir = annotateIr("main.js", programOf(STATIC["constants in a function that calls itself"]!));
    expect(ir).not.toContain("buffer.set");
  });
});

describeNumberPrograms("#9055 answers what the JS engine does", { ...STATIC, ...ON_THE_HEAP });
