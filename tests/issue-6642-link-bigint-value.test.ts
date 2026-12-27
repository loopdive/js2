// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6642: `typeof` and `===` see the bigint in an untyped value.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
  export const NS = Object.freeze({
    __proto__: null,
    giveBigInt() { return 217175010_123_456_789n; },
  });`;

describe("#6642 a bigint in an untyped value", () => {
  it("has the type bigint when it comes from another file", async () => {
    const main = `export function f() { return typeof NS.giveBigInt(); }`;
    expect((await exportsOfTwoFiles(PROVIDER, "NS", main)).f!()).toBe("bigint");
  });

  it("equals only the same bigint", async () => {
    const exports = await js2Exports(`
      function make(): any { return 217175010_123_456_789n; }
      function same(v: any, w: any): string { return v === w ? "same" : "different"; }
      export function literal(): string { const v = make(); return v === 217175010123456789n ? "same" : "different"; }
      export function untyped(): string { return same(make(), 217175010123456789n); }
      export function otherBigint(): string { const v = make(); return v === 1n ? "same" : "different"; }
      export function number(): string { const v = make(); return v === 5 ? "same" : "different"; }
    `);
    expect(exports.literal!()).toBe("same");
    expect(exports.untyped!()).toBe("same");
    expect(exports.otherBigint!()).toBe("different");
    expect(exports.number!()).toBe("different");
  });
});
