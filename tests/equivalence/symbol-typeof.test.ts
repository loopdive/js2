// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { assertEquivalent } from "./standalone-helpers.js";

describe("Symbol typeof and uniqueness", () => {
  it.each([
    ["typeof Symbol() returns 'symbol'", 'const s = Symbol(); return typeof s === "symbol";'],
    ["typeof Symbol('desc') returns 'symbol'", 'const s = Symbol("test"); return typeof s === "symbol";'],
    ["Symbol() creates unique values", "const s1 = Symbol(); const s2 = Symbol(); return s1 !== s2;"],
    ["same Symbol is identical to itself", "const s = Symbol(); return s === s;"],
    [
      "Symbol with same description are still unique",
      'const s1 = Symbol("x"); const s2 = Symbol("x"); return s1 !== s2;',
    ],
  ])("%s", async (_name, body) => {
    await assertEquivalent(`export function test(): boolean { ${body} }`, [{ fn: "test", args: [] }]);
  });
});
