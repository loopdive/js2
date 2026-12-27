// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

describe("#3663 Object.defineProperty with a descriptor that is not a literal", () => {
  it.each([
    ["an object of its own", "const from: any = { value: 7, writable: true, configurable: true };"],
    [
      "fields that the descriptor inherits",
      "const from: any = /descriptor/; (RegExp.prototype as any).value = 7; (RegExp.prototype as any).writable = true;",
    ],
  ])("%s", async (_name, descriptor) => {
    const source = `export function run(): string {
      const target: any = /target/;
      ${descriptor}
      Object.defineProperty(target, "x", from);
      const made = target.x;
      target.x = 9;
      const answer = made + " " + target.x + " " + Object.keys(target).length;
      delete (RegExp.prototype as any).value;
      delete (RegExp.prototype as any).writable;
      return answer;
    }`;
    const { js2, node } = await bothAnswers(source, "run");
    expect(js2).toBe(node);
  });
});
