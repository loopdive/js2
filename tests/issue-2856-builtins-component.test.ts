// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #2856 builtins component: exact Math helpers, bounded number formatting,
// literal String.replace, and numeric bitwise-not.

import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

async function compileSource(source: string, extra: Record<string, unknown> = {}) {
  const result = await compile(source, {
    fileName: "issue-2856-builtins-component.ts",
    ...extra,
  });
  expect(result.success, result.errors[0]?.message).toBe(true);
  return result;
}

async function expectNodeAnswers(source: string): Promise<void> {
  const js2 = await js2Exports(source);
  for (const [name, run] of Object.entries(nodeExports(source))) expect(js2[name]!(), name).toBe(run());
}

describe("#2856 builtins component", () => {
  it("compiles the playground builtins main", async () => {
    const source = await readFile("website/playground/examples/js/builtins.ts", "utf8");
    await compileSource(source, { fileName: "website/playground/examples/js/builtins.ts" });
  });

  it("matches Node for direct and self-hosted Math methods", async () => {
    const source = `
      export function abs(): number { return Math.abs(-3.5); }
      export function sqrt(): number { return Math.sqrt(144); }
      export function floor(): number { return Math.floor(3.9); }
      export function ceil(): number { return Math.ceil(3.1); }
      export function trunc(): number { return Math.trunc(-3.9); }
      export function sin(): number { return Math.sin(0.75); }
      export function cos(): number { return Math.cos(0.75); }
      export function exp(): number { return Math.exp(1.25); }
      export function log(): number { return Math.log(3.5); }
      export function log2(): number { return Math.log2(32); }
      export function pow(): number { return Math.pow(2.5, 3); }
      export function atan2(): number { return Math.atan2(1, -1); }
    `;
    await expectNodeAnswers(source);
  });

  it("matches Node for ToInt32 bitwise-not edge values", async () => {
    const source = `
      export function zero(): number { return ~0; }
      export function minusOne(): number { return ~-1; }
      export function highBit(): number { return ~2147483648; }
      export function uintMax(): number { return ~4294967295; }
      export function uintWrap(): number { return ~4294967296; }
      export function belowIntMin(): number { return ~-2147483649; }
      export function fraction(): number { return ~1.9; }
      export function negativeZero(): number { return ~-0; }
      export function nan(): number { return ~(0 / 0); }
      export function positiveInfinity(): number { return ~(1 / 0); }
      export function negativeInfinity(): number { return ~(-1 / 0); }
    `;
    await expectNodeAnswers(source);
  });

  it("matches Node for bounded literal toFixed and literal replace", async () => {
    const source = `
      export function fixedOne(): string { return Math.log2(1024).toFixed(1); }
      export function fixedSix(): string { return Math.atan2(1, 1).toFixed(6); }
      export function replaceLiteral(): string {
        const hello = "Hello, WebAssembly!";
        return hello.replace("Hello", "Hi");
      }
    `;
    await expectNodeAnswers(source);
  });

  it("keeps class methods named like builtins on ordinary class dispatch", async () => {
    const source = `
      class Formatter {
        replace(value: number): number { return value + 1; }
        toFixed(value: number): number { return value * 2; }
      }
      export function classNamedMethods(): number {
        const formatter = new Formatter();
        return formatter.replace(4) + formatter.toFixed(3);
      }
    `;
    await expectNodeAnswers(source);
  });

  it("answers as Node for initializers that contradict their annotation", async () => {
    const source = `
      export function invalidFixed(): string {
        const value: number = "aba";
        return value.toFixed(1);
      }
      export function invalidMath(): number {
        const value: number = "aba";
        return Math.sin(value);
      }
      export function invalidTilde(): number {
        const value: number = "aba";
        return ~value;
      }
      export function inferredFixed(): string {
        const value = 1.25;
        return value.toFixed(1);
      }
      export function inferredMath(): number {
        const value = 0.5;
        return Math.sin(value);
      }
      export function inferredTilde(): number {
        const value = 1.9;
        return ~value;
      }
    `;
    await compileSource(source, { skipSemanticDiagnostics: true });
  });

  it("replaces in a string parameter", async () => {
    const source = `export function typedReplace(value: string): string { return value.replace("a", "x"); }`;
    for (const extra of [{}, { nativeStrings: true }]) {
      await compileSource(source, extra);
    }
  });
});
