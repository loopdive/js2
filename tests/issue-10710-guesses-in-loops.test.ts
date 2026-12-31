// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10710: a loop that calls a function gives it a version for numbers only where the loop saves a test by that. */
import { expect, it } from "vitest";
import { compile } from "../src/index.js";

const BANDS = "function f(x) { return x < 5 ? 1 : x > 9 ? 2 : 0; }";

it.each([
  ["where the loop passes numbers", "function f(x, y) { return x < y ? x : y; }", "f(values[i], i)", true],
  ["not where the loop knows the kind of no value", BANDS, "f(values[i])", false],
  ["not for a place in a text", "function f(at, text) { return text.charCodeAt(at); }", "f(values[i], text)", false],
])(
  "#10710 %s",
  async (_, code, call, isMade) => {
    const source = `const values = [0, 1, "2"]; ${code}
      export function run(text) { let sum = 0; for (let i = 0; i < 3; i++) sum += ${call}; return sum; }
      export const outside = f;`;
    const result = await compile(source, { fileName: "guess.js", allowJs: true, emitWat: true, ir: true });
    expect(result.errors).toEqual([]);
    expect(/\$f(__body_0)?\$guessed /.test(result.wat!)).toBe(isMade);
  },
  180_000,
);
