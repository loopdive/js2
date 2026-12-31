// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #3520: what a literal eval declares is called and kept as in Node.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

it("#3520 a function and an accessor in the text of an eval", async () => {
  const { js2, node } = await allAnswers(`
    export function declares(): number {
      return eval("function increment(value) { return value + 1; } increment(2);");
    }
    export function accessor(): number {
      eval("({ value: 1, get value() {} });");
      return 1;
    }
  `);
  expect(js2).toEqual(node);
});
