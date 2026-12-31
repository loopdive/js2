// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2949 S5.P — claim the landed dynamic truthiness/equality/relational/
// arithmetic producers and keep the selector's parameter ABI aligned with the
// direct callable.

import { wrapCompiledExports } from "../src/runtime.js";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const DYNAMIC_HELPERS = `
export function isModifier(ch: any): boolean {
  return ch === 105 || ch === 109 || ch === 115;
}

export function isLooseDigit(ch: any): boolean {
  return ch == 53;
}

export function isDigit(ch: any): boolean {
  return ch >= 48 && ch <= 57;
}

export function dec(ch: any): number {
  return ch - 1;
}

export function truth(ch: any): number {
  return ch ? 1 : 0;
}
`;

async function compileStandalone(source: string) {
  const result = await compile(source, {
    allowJs: true,
    fileName: "issue-2949-s5-p.ts",
    skipSemanticDiagnostics: true,
    target: "standalone",
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  try {
    new WebAssembly.Module(result.binary);
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n${result.errors.map((entry) => entry.message).join("\n")}`,
    );
  }
  return result;
}

describe("#2949 S5.P dynamic-operator claim flip", () => {
  it("emits and runs the Acorn-style dynamic helper family in standalone", async () => {
    const result = await compileStandalone(DYNAMIC_HELPERS);

    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    expect((wrapCompiledExports(result, instance).isModifier as (value: unknown) => boolean)(105)).toBe(true);
    expect((wrapCompiledExports(result, instance).isModifier as (value: unknown) => boolean)(53)).toBe(false);
    expect((wrapCompiledExports(result, instance).isLooseDigit as (value: unknown) => boolean)(53)).toBe(true);
    expect((wrapCompiledExports(result, instance).isLooseDigit as (value: unknown) => boolean)(54)).toBe(false);
    expect((wrapCompiledExports(result, instance).isDigit as (value: unknown) => boolean)(53)).toBe(true);
    expect((wrapCompiledExports(result, instance).dec as (value: unknown) => number)(53)).toBe(52);
    expect((wrapCompiledExports(result, instance).truth as (value: unknown) => number)(0)).toBe(0);
    expect((wrapCompiledExports(result, instance).truth as (value: unknown) => number)(53)).toBe(1);
  });

  it("projects a concrete implicit parameter ABI before claim and emits without parity withdrawal", async () => {
    const result = await compileStandalone(`
      function hexToInt(ch) {
        if (ch >= 65 && ch <= 70) return 10 + (ch - 65);
        if (ch >= 97 && ch <= 102) return 10 + (ch - 97);
        return ch - 48;
      }

      export function parseHex() {
        return hexToInt(66) * 100 + hexToInt(101);
      }
    `);

    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    expect((wrapCompiledExports(result, instance).parseHex as () => number)()).toBe(1114);
  });

  it("boxes a concrete numeric result at an explicit-any direct-call boundary", async () => {
    const result = await compileStandalone(`
      function sameValue(actual: any, expected: any): number {
        return actual === expected ? 1 : 0;
      }

      export function checkPow(): number {
        return sameValue(Math.pow(2, 3), 8);
      }
    `);

    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    expect((wrapCompiledExports(result, instance).checkPow as () => number)()).toBe(1);
  });
});
