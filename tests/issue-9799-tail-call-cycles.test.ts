// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9799) Strict functions that call each other in tail position take one frame, also where the compiler proves what
// they give and one of the calls hands over a dynamic value.
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { buildNumberProgram, type NumberProgram, numberProgramSource } from "./helpers/number-programs.js";

/** Chains of 100,000 calls, each of which ends in 7. */
const CHAINS: Readonly<Record<string, NumberProgram>> = {
  "two function values, one of which gets more than it takes": [
    `const even = function (n) { return n === 0 ? 7 : odd(n - 1, "more"); };
     const odd = function (n) { return n === 0 ? 3 : even(n - 1); };`,
    "return even(100000);",
  ],
  "a function and a method": [
    `const shelf = { go(n) { return n === 0 ? 3 : back(n - 1); } };
     function back(n) { return n === 0 ? 7 : shelf.go(n - 1); }`,
    "return back(100000);",
  ],
  "a function that gets the next one": [
    `function first(n, next) { return n === 0 ? 7 : next(n - 1, first); }
     const second = (n, next) => next(n, second);`,
    "return first(100000, second);",
  ],
  "a method that gives a text": [
    `const shelf = { go(n) { return n === 0 ? "no" : back(n - 1); } };
     function back(n) { return n === 0 ? "exactly" : shelf.go(n - 1); }`,
    "return back(100000).length;",
  ],
  "a function value and a method, and behind them another function value": [
    `const last = (n) => (n === 0 ? 7 : last(n - 1));
     const start = (n) => shelf.go(n), shelf = { go(n) { return n > 100000 ? start(n - 1) : last(n); } };`,
    "return start(200009);",
  ],
};

describe("#9799: a chain of tail calls has one frame", () => {
  describe.each(["wasmgc", "linear"] as const)("on %s", (backend) => {
    it.each(Object.entries(CHAINS))("through %s", async (_name, program) => {
      expect((await buildNumberProgram(numberProgramSource(program), backend)).value).toBe(7);
    });
  });
});

describe("#9799: the result keeps its type", () => {
  const signatureIn = (source: string, name: string): string =>
    new RegExp(`${name}.*-> (\\S+)`).exec(annotateIr("main.js", source))![1]!;

  it.each([
    [
      "in a cycle of functions that all give numbers",
      `function other(n) { return n === 0 ? 0.5 : count(n - 1); }
       function count(n) { return n === 0 ? 1 : other(n - 1); }`,
    ],
    [
      "where the chain ends in a method",
      `const shelf = { go(n) { return n; } };
       function count(n) { return n === 0 ? 1 : shelf.go(n - 1); }`,
    ],
    [
      "where the call stands in a try block",
      `const shelf = { go(n) { return count(n); } };
       function count(n) { try { return n === 0 ? 1 : shelf.go(n - 1); } catch (e) { return 0; } }`,
    ],
  ])("%s", (_name, functions) => {
    expect(signatureIn(`${functions} export function run() { return count(5); }`, "count")).toBe("f64");
  });
});
