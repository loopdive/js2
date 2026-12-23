// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const functions = (source: string) =>
  literalDynamicCodeTexts("test.js", source).filter((row) => row.kind === "function");

it("allows a sloppy eval parameter even if the constructor caller is strict", async () => {
  await agreesWithNode(
    `"use strict";
var a = Function("eval", "return 7;");
var b = new Function("x", "eval", "return x;");
var out = a.length + "|" + a(3) + "|" + b.length + "|" + b(4, 5);`,
    true,
    runnerOptions(),
  );
}, 180000);

it.each([
  `Function("eval", "'use strict'; return 1;")`,
  `Function("eval", "return eval('1')")`,
  `Function("eval", "return eval")`,
  `Function("x = eval('1')", "return x")`,
  `Function("return eval('1')")`,
])("does not admit a strict binding or an eval reference in %s", (source) => {
  expect(functions(source)).toEqual([]);
});

it("retains a source for an unused eval parameter", () => {
  expect(functions(`Function("eval", "return;")`)).toHaveLength(1);
});
