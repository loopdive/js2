// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9611: the literals of a program that runs no constructor of its own are structs too, where their code can run again. */
import { describe, expect, it } from "vitest";
import { checkLiterals, engineAnswerOf, run, structLiterals } from "./helpers/sealed-programs.js";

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
    [
      "a function that fills them later",
      "function m(i) { var o = {}; o.a = i; return o; } function test() { return m(1).a; }",
      ["{}"],
    ],
    [
      "a function that is called where it is written",
      "var o = (function () { return { a: 1 }; })(); function test() { return o.a; }",
      [],
    ],
    ["the start of the program only", "var o = { a: 1 }; function test() { return o.a; }", []],
    [
      "a function that hands them to the language",
      "function m() { return { a: 1 }; } function test() { return JSON.stringify(m()); }",
      [],
    ],
  ])("finds those in %s", (_, source, literals) => checkLiterals(source, literals));

  const THENABLE = "var s = ''; function mk() { return { a: 3, then: function (r) { s += this.a; r(1); } }; }";
  it.each([
    ["an async function", "async function f() { return mk(); } f();"],
    ["an async arrow function", "var f = async () => mk(); f();"],
    ["an async generator", "async function* f() { yield mk(); } f().next();"],
    ["a promise's executor", "new Promise(function (r) { r(mk()); });"],
    [
      "an instance's async method",
      "function Z() { this.then = function (r) { r(1); }; } (async function () { return new Z(); })();",
    ],
  ])("answers like node with a `then` that settles %s", async (_, code) => {
    const source = `${THENABLE} function test() { ${code} return s + mk().a; }`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("does not look for them in a build without optimizers", async () => {
    expect(await structLiterals(MAKER, "fast")).toHaveLength(1);
    expect(await structLiterals(MAKER, "quick-build")).toEqual([]);
  });
});
