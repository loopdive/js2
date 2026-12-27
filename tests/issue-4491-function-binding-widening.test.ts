// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4491) A function declaration's name is a variable that can be assigned: `function g() {}; g = 123;` leaves `123`
 * in `g`, at the top of a script and in a block (§B.3.3), where the block has a binding of its own.
 */
import { describe, expect, it } from "vitest";
import { printedLines } from "./helpers/both-answers.js";

describe("#4491 T12 — assignment over a function-declaration binding", () => {
  it("module scope: the write lands and typeof follows the VALUE, not the checker type", async () => {
    const report = await printedLines(`
      function g() { return 1; }
      g = 123;
      console.log((typeof g) + "|" + (g === 123) + "|" + String(g));
    `);
    expect(report).toEqual(["number|true|123"]);
  });

  it("module scope: a dynamic read of the reassigned binding sees the new value", async () => {
    const report = await printedLines(`
      function g() { return 1; }
      function look(v) { return typeof v; }
      var after;
      g = 123;
      after = g;
      console.log(look(after) + "|" + (after === 123));
    `);
    expect(report).toEqual(["number|true"]);
  });

  it("module scope: a function binding that is NEVER reassigned keeps folding", async () => {
    const report = await printedLines(`
      function h() { return 1; }
      console.log((typeof h) + "|" + h());
    `);
    expect(report).toEqual(["function|1"]);
  });

  it("§B.3.3 block scope: the block binding is mutable and independent of the var binding", async () => {
    const report = await printedLines(`
      var initialIsFn, currentBV, varIsFn, callResult;
      (function () {
        {
          function f() { initialIsFn = typeof f; f = 123; currentBV = f; return 'decl'; }
        }
        varIsFn = typeof f;
        callResult = f();
      }());
      console.log(initialIsFn + "|" + currentBV + "|" + varIsFn + "|" + callResult);
    `);
    expect(report).toEqual(["function|123|function|decl"]);
  });

  it("§B.3.3 block scope: the same shape under `switch`", async () => {
    const report = await printedLines(`
      var initialIsFn, currentBV, varIsFn, callResult;
      (function () {
        switch (1) {
          case 1:
            function f() { initialIsFn = typeof f; f = 123; currentBV = f; return 'decl'; }
        }
        varIsFn = typeof f;
        callResult = f();
      }());
      console.log(initialIsFn + "|" + currentBV + "|" + varIsFn + "|" + callResult);
    `);
    expect(report).toEqual(["function|123|function|decl"]);
  });
});
