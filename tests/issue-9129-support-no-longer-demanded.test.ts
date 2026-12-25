// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9129) A program whose only number format is in code the optimizer removes, against Node.
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

it.each([
  ["a constant", `console.log(false);`],
  ["a comparison that is always false", `console.log(typeof Error.foo === "x"); console.log(1 === "x");`],
  ["beside a RegExp literal, whose support stays", `console.log(false); console.log(/a/.test("a"));`],
  ["a RegExp literal in code that never runs", `if (false) /b/.test("b"); console.log(false ? /b/ : "x");`],
  ["both, beside a number", `if (false) /b/.test("b"); console.log(1.5);`],
  [
    "a radix alone, whose formatter is the support's own body",
    `console.log(new Number(255).toString(16));
var radixOnly = new Number(255).toString(2);`,
  ],
  ["beside a number, whose format stays", `console.log(true, 1.5);`],
])(
  "#9129 %s",
  async (_what, text) => {
    await modulesPrintAsNode({ "entry.mjs": text });
  },
  120_000,
);
