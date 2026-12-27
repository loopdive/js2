// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #3912 — no target without a JS host asks the host to turn its strings and numbers into JavaScript's. */
import { describe, it, expect } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";

const NATIVE_STRING_LANES: ReadonlyArray<[string, CompileOptions]> = [
  ["strictNoHostImports", { strictNoHostImports: true }],
  ["standalone", { target: "standalone" }],
  ["wasi", { target: "wasi" }],
];

const SHAPES: ReadonlyArray<[string, string]> = [
  ["JSON.stringify(obj)", `export function main(o: object): string { return JSON.stringify(o); }`],
  ["parseInt(native string)", `export function test(): number { const s = "42"; return parseInt(s, 10); }`],
  ["Number(native string)", `export function test(): number { const s = "42"; return Number(s); }`],
  ["number->string", `export function test(): number { const n = 255; return n.toString(16).length; }`],
  ["String(n)", `export function test(): number { const n = 42; return String(n).length; }`],
  ["toFixed", `export function test(): number { const n = 3.14; return n.toFixed(2).length; }`],
  ["join", `export function test(): number { const a = [1, 22]; return a.join(",").length; }`],
];

function envImportsOf(binary: Uint8Array): string[] {
  return WebAssembly.Module.imports(new WebAssembly.Module(binary))
    .filter((i) => i.module === "env")
    .map((i) => i.name);
}

describe("#3912 — every nativeStrings-implying lane still builds", () => {
  // One test PER LANE, not per lane×shape: each vitest task costs a reporter
  // RPC, and these compiles are heavy. Coverage is identical — the shape name
  // travels in the assertion message so a failure still names the exact case.
  for (const [laneName, opts] of NATIVE_STRING_LANES) {
    it(`${laneName}: every shape compiles without the string bridge`, async () => {
      for (const [shapeName, src] of SHAPES) {
        const result = await compile(src, { fileName: "test.ts", ...opts });
        expect(result.success, `${laneName} / ${shapeName}: ${result.errors.map((e) => e.message).join("; ")}`).toBe(
          true,
        );
        expect(
          envImportsOf(result.binary).filter((n) => n.startsWith("__str_")),
          `${laneName} / ${shapeName} must request no host string-bridge imports`,
        ).toEqual([]);
      }
    });
  }

  it("no nativeStrings lane imports an env.number_* formatter", async () => {
    for (const [laneName, opts] of NATIVE_STRING_LANES) {
      const result = await compile(
        `export function test(): number { const n = 255; return n.toString(16).length + n.toFixed(2).length; }`,
        { fileName: "test.ts", ...opts },
      );
      expect(result.success, `${laneName} compile`).toBe(true);
      expect(
        envImportsOf(result.binary).filter((n) => n.startsWith("number_")),
        `${laneName} number formatter imports`,
      ).toEqual([]);
    }
  });
});
