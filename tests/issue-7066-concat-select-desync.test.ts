// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7066 — a text and a value that is a text or a number are joined as in Node.
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

describe("#7066 `+` of a text and a value of one of two types", () => {
  it("answers as in Node", async () => {
    const { b, c, s, n } = await js2Exports(`
      export function b(n: number): string { return "v" + (n > 0 ? "p" : 0); }
      export function c(n: number, s: string): string { return "v" + (n > 0 ? s : 0); }
      export function s(): string { return "a" + "b"; }
      export function n(): number { return 1 + (2 << 1); }`);
    expect([b!(1), b!(-1), c!(1, "q"), c!(-1, "q"), s!(), n!()]).toEqual(["vp", "v0", "vq", "v0", "ab", 5]);
  });
});
