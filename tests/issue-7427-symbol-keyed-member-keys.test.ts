// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7427) A built-in method with a symbol as its key is found on the prototype.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

it("`String.prototype[Symbol.iterator]` called on a text gives its characters", async () => {
  const { js2, node } = await allAnswers(`export function run(): string {
    const iterator: any = String.prototype[Symbol.iterator].call("ab");
    return iterator.next().value + iterator.next().value + iterator.next().done;
  }`);
  expect(js2).toEqual(node);
});
