// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";

import { compileAndRun } from "./standalone-helpers.js";

describe("IR slice 10 — RegExp through IR (#1169i, step A)", () => {
  it("(a) RegExp literal + .test() returns boolean", async () => {
    const source = `
      export function run(): boolean {
        const r = /foo/g;
        return r.test("foobar");
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(1); // boolean true → i32 1
  });

  it("(b) RegExp literal + .test() returns false on no match", async () => {
    const source = `
      export function run(): boolean {
        const r = /xyz/;
        return r.test("foobar");
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(0);
  });

  it("(c) new RegExp(pattern) constructor", async () => {
    const source = `
      export function run(): boolean {
        const r = new RegExp("hello");
        return r.test("say hello world");
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(1);
  });

  it("(d) new RegExp(pattern, flags) constructor with two args", async () => {
    const source = `
      export function run(): boolean {
        const r = new RegExp("HELLO", "i");
        return r.test("hello world");
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(1);
  });

  it("(e) RegExp literal flags are preserved (case-insensitive)", async () => {
    const source = `
      export function run(): boolean {
        const r = /abc/i;
        return r.test("ABC");
      }
    `;
    const result = await compileAndRun(source, "run", []);
    expect(result).toBe(1);
  });
});
