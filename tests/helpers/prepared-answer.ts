// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compiles a program with a `test()` on the Prepared path and runs it, next to the answer of the JS engine. */
import { createContext, runInContext } from "node:vm";
import { expect } from "vitest";
import { compile } from "../../src/test262/test262-prepared-entry.js";

const OPTIONS = {
  fileName: "sealed.ts",
  allowJs: true,
  skipSemanticDiagnostics: true,
  target: "standalone",
  // The reader's `export` makes it a module, whose code would be strict, unlike the engine's script.
  inferModuleStrictArguments: false,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
} as const;

/** The program's `test()` gives a string; the module answers it one unit at a time. */
const READER = `
var __text;
export function unit(i: number): number { if (i === 0) __text = String(test()); return i < __text.length ? __text.charCodeAt(i) : -1; }`;

export async function unitsOf(source: string): Promise<{ unit: (i: number) => number; binary: Uint8Array }> {
  const result = await compile(source + READER, { ...OPTIONS } as never);
  expect(result.success, result.success ? "" : JSON.stringify(result.errors)).toBe(true);
  const { exports } = (await WebAssembly.instantiate(result.binary as BufferSource, {})).instance;
  return { unit: exports.unit as (i: number) => number, binary: result.binary };
}

export async function answerOf(source: string): Promise<{ answer: string; binary: Uint8Array }> {
  const { unit, binary } = await unitsOf(source);
  let answer = "";
  for (let i = 0, code = unit(0); code >= 0; code = unit(++i)) answer += String.fromCharCode(code);
  return { answer, binary };
}

export const engineAnswerOf = (source: string): string => String(runInContext(`${source}\ntest()`, createContext({})));
