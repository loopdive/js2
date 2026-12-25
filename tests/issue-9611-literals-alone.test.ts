// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9611: the literals of a program that runs no constructor of its own are structs too, where their code can run again. */
import { describe, expect, it } from "vitest";
import { checkLiterals, structLiterals } from "./helpers/sealed-programs.js";

const MAKER = "function m(i) { return { a: i, b: i + 1 }; } function test() { return m(1).a + m(2).b; }";

describe("#9611 literals in a program without constructors", { timeout: 120_000 }, () => {
  it.each([
    ["a function", MAKER, ["{ a: i, b: i + 1 }"]],
    [
      "a loop",
      "var o = null; for (var i = 0; i < 4; i++) o = { up: o, i: i }; function test() { return o.up.i; }",
      ["{ up: o, i: i }"],
    ],
    ["a function, beside a constructor of the language", `var seen = new Map(); ${MAKER}`, ["{ a: i, b: i + 1 }"]],
    [
      "a function, and one that runs once",
      `var once = { c: 5 }; ${MAKER.replace("m(1).a", "once.c + m(1).a")}`,
      ["{ a: i, b: i + 1 }", "{ c: 5 }"],
    ],
    ["the start of the program only", "var o = { a: 1 }; function test() { return o.a; }", []],
    [
      "a function that hands them to the language",
      "function m() { return { a: 1 }; } function test() { return JSON.stringify(m()); }",
      [],
    ],
  ])("finds those in %s", (_, source, literals) => checkLiterals(source, literals));

  it("does not look for them in a build without optimizers", async () => {
    expect(await structLiterals(MAKER, "fast")).toHaveLength(1);
    expect(await structLiterals(MAKER, "quick-build")).toEqual([]);
  });
});
