// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

it("#4584 a class with a parameter property", async () => {
  const { js2, node } = await allAnswers(`
    class Box {
      constructor(public value: number) {}
      read(): number { return this.value; }
    }
    export function main(): number { return new Box(7).read(); }
  `);
  expect(js2).toEqual(node);
});
