// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #2949: a function of `any` hands every value through. An object comes back as a copy.
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

describe("#2949 a parameter and a result of type any", () => {
  it("keep every value", async () => {
    const { pass } = await js2Exports("export function pass(x: any): any { return x; }");
    for (const value of [42, "hello", null, undefined, true, { a: 1 }]) expect(pass!(value)).toEqual(value);
  });
});
