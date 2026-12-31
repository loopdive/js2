// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8886, #8951) Programs about arrays of numbers: each runs compiled and in the JS engine. */
import { createContext, runInContext } from "node:vm";
import { expect } from "vitest";
import type { Test262CompileOptions } from "../../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./backend-parity.js";
import type { Backend } from "./neutral-programs.js";
import { compileMultiAfterRpc } from "./prepared-compile-after-rpc.js";

export type { Backend };

/** A fresh module for each run of the same program before and after optimization. */
export function numberRunner(binary: Uint8Array) {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  (exports.__module_init as (() => void) | undefined)?.();
  return exports.run as () => number;
}

/** Compiles `source` on the Prepared path and runs it, as test262 does where its exceptions have a kind. */
export async function buildNumberProgram(
  source: string,
  backend: Backend,
  exceptionKindExport = false,
  output: Pick<Test262CompileOptions, "emitWat" | "forcedMisses"> = {},
) {
  const result = await compileMultiAfterRpc({ "main.js": source }, "main.js", {
    ...laneOptions(backend),
    exceptionKindExport,
    ...output,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const run = numberRunner(result.binary);
  const binary = Buffer.from(result.binary);
  // Only a realm that makes a typed array or an array has its methods.
  return {
    run,
    value: run(),
    bytes: binary.length,
    ...(output.emitWat && { wat: result.wat, binary: result.binary }),
    realm: ["BYTES_PER_ELEMENT", "Array.prototype."].some((name) => binary.includes(name)),
    // A store into an object.
    storesMembers: binary.includes("__member_set"),
    // (#10062) The quick test whether an array is iterated by its indices.
    testsIteration: binary.includes("js.object.iterates-by-indices"),
    // (#10084) The one whether the realm's own methods iterate arrays.
    testsIterationMethods: binary.includes("js.object.keeps-array-iterator"),
  };
}

/** What `source` answers in the JS engine. */
export const expectedNumber = (source: string): number =>
  Number(runInContext(`"use strict";\n${source.replace(/export /g, "")}\nrun()`, createContext({})));

/** Module-level code, and the body of a function that answers a number. */
export type NumberProgram = readonly [module: string, body: string];
export const numberProgramSource = ([module, body]: NumberProgram): string =>
  `let started = 0;\n${module}\nstarted++;\nfunction body() { ${body} }\nexport function run() { return +body(); }`;

/** `body` ends with `out`, a list of what it saw. The program answers a hash of its text. */
export const seen = (module: string, body: string): NumberProgram => [
  module,
  `const out = []; ${body}
   const text = out.join(); let hash = text.length;
   for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
   return hash;`,
];

/** `program` answers the same number compiled as in the JS engine. */
export async function expectSameNumber(program: NumberProgram, backend: Backend): Promise<void> {
  const source = numberProgramSource(program);
  expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
}
