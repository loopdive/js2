// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6986 — Intl on the native semantic regime: a build that has no host Intl
// rejects `Intl` at compile time instead of failing silently at run time. (The
// `intl` host accelerator left main with the JS host mode, #8110.)

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

type Options = Parameters<typeof compile>[1];

async function compileErrors(source: string, options: Options): Promise<string> {
  const result = await compile(source, { fileName: "issue-6986.ts", ...options });
  expect(result.success).toBe(false);
  return result.errors.map((error) => error.message).join("\n");
}

describe("#6986 no host Intl: a compile error, never a silent run-time failure", () => {
  const uses = [
    `export function run(): string { return new Intl.NumberFormat("en-US").format(1); }`,
    `export function run(): number { return new Intl.Collator("de").compare("a", "b"); }`,
    `export function run(): string { return typeof Intl; }`,
    `export function run(): number { return Intl.DateTimeFormat.supportedLocalesOf(["en"]).length; }`,
  ];

  it("standalone and WASI name the missing ICU data and the accelerator", async () => {
    for (const target of ["standalone", "wasi"] as const) {
      for (const source of uses) {
        const errors = await compileErrors(source, { target });
        expect(errors).toContain(`is not available in --target ${target}`);
        expect(errors).toContain("--host-accelerator intl");
      }
    }
  });
});
