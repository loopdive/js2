// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8998: a function whose last statement is a loop that only a `return` leaves answers a number, where each `return` does. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { describeNumberPrograms, type ProgramWithFunctions } from "./helpers/integer-programs.js";

/** Each body answers a number wherever the loop ends. */
const ENDLESS: Record<string, string> = {
  "while (true)": `while (true) { k = (k * 5 + 1) & 63; if (BYTES[k] % 9 === n) return k; if (k === i) return -1; }`,
  "for without a condition": `for (;;) { k = (k + 7) & 63; if (k === n || k === i) return k; }`,
  "do while (true)": `do { k = (k + 3) & 63; if (k === n || k === i) return k; } while (true);`,
  "breaks that leave a loop and a switch inside it": `while (true) { for (;;) { k = k + 1; if (k > n) break; } switch (k & 3) { case 0: return k; default: break; } inner: { if (k > 50) break inner; n = n + 1; } }`,
};

const COMPLETING: Record<string, string> = {
  "a break": `while (true) { k = k + 1; if (k > 9) break; if (k === n) return k; }`,
  "a loop with a label": `outer: while (true) { for (;;) { k = k + 1; if (k > 9) break outer; if (k === n) return k; } }`,
  "a break behind the end of a loop inside it": `while (true) { for (;;) { k = k + 2; if (k > 4) break; } if (k === n) return k; break; }`,
  "a condition": `while (k < 9) { k = k + 1; if (k === n) return k; }`,
};

const walk = (body: string): string => `function walk(i, n) { let k = i; ${body} }`;
const headerOf = (body: string): string => {
  const ir = annotateIr(
    "main.js",
    `const BYTES = new Uint8Array(64); ${walk(body)} export function run() { return walk(1, 5); }`,
  );
  return /func @walk\(.*\) -> .*/.exec(ir)![0];
};

/** Sums what `walk` answers, 1000 for `undefined`. */
const sums = (bodies: Record<string, string>): Record<string, ProgramWithFunctions> =>
  Object.fromEntries(
    Object.entries(bodies).map(([name, body]) => [
      name,
      [
        walk(body),
        "let s = 0; for (let i = 0; i < 9; i++) { const k = walk(i, i * 3); s = s * 3 + (k === undefined ? 1000 : k); } return s;",
      ],
    ]),
  );

describe("#8998 a function that ends in a loop", () => {
  it.each(Object.entries(ENDLESS))("answers a number behind %s", (_, body) => {
    expect(headerOf(body)).toMatch(/-> (f64|i32) \{$/);
  });

  it.each(Object.entries(COMPLETING))("can answer undefined behind %s", (_, body) => {
    expect(headerOf(body)).toMatch(/-> externref \{$/);
  });
});

describeNumberPrograms("#8998 answers what the JS engine does behind a last loop", sums({ ...ENDLESS, ...COMPLETING }));
