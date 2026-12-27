// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #4034: a program that only computes with numbers does not carry the runtime of strings and arrays. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const PROGRAMS = {
  "a function that returns its number": "export function run(n){return n;}",
  "a loop over numbers": `/** @param {number} n @returns {number} */
    export function run(n) {
      let a = 0;
      let b = 1;
      for (let i = 0; i < n; i++) {
        const next = (a + b) | 0;
        a = b;
        b = next;
      }
      return a | 0;
    }`,
};

describe("#4034 the size of a program with numbers only", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_title, source) => {
    const result = await compile(source, { fileName: "issue-4034.js", target: "wasi", optimize: 3 });
    expect(result.success, result.errors[0]?.message).toBe(true);
    expect(result.binary.length).toBeLessThan(5_000);
  });
});
