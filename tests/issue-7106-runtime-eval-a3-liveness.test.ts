// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — evaluated code and the functions of the script around it, behind test262's harness.
import { it } from "vitest";
import { compileHarnessBody, runModuleInit } from "./helpers/harness-module-init.js";

it.each([
  [
    "leaves the functions alone that it does not name",
    'var e = new Test262Error("m"); (0, eval)("1"); assert.sameValue(e.constructor, Test262Error);',
  ],
  [
    "may replace a function of the script",
    '(0, eval)("Test262Error = function () { this.mine = 1; };"); if (new Test262Error().mine !== 1) { throw "old"; }',
  ],
])("%s", async (_, body) => runModuleInit(await compileHarnessBody(body)));
