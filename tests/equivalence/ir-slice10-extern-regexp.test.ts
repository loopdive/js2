// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { assertEquivalent } from "./standalone-helpers.js";

describe("IR slice 10 — RegExp through IR (#1169i, step A)", () => {
  it.each([
    ["(a) RegExp literal + .test() returns boolean", 'const r = /foo/g; return r.test("foobar");'],
    ["(b) RegExp literal + .test() returns false on no match", 'const r = /xyz/; return r.test("foobar");'],
    ["(c) new RegExp(pattern) constructor", 'const r = new RegExp("hello"); return r.test("say hello world");'],
    [
      "(d) new RegExp(pattern, flags) constructor with two args",
      'const r = new RegExp("HELLO", "i"); return r.test("hello world");',
    ],
    ["(e) RegExp literal flags are preserved (case-insensitive)", 'const r = /abc/i; return r.test("ABC");'],
  ])("%s", async (_name, body) => {
    await assertEquivalent(`export function run(): boolean { ${body} }`, [{ fn: "run", args: [] }]);
  });
});
