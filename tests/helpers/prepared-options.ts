// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The options of a compile on the strict Prepared path. Without an import of the compiler, for a test that starts it in
// another process (#8712).
import type { Test262CompileOptions } from "../../src/test262/test262-prepared-entry.js";

export const preparedOptions = (): Test262CompileOptions =>
  ({
    wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
    backend: "wasmgc",
    target: "standalone",
    sourceMap: false,
    optimize: false,
    emitWat: false,
    fileName: "test.js",
    allowJs: true,
  }) as Test262CompileOptions;

/**
 * (#7354 O1) The options `scripts/test262-worker.mjs` compiles an original-harness script row with: no semantic
 * diagnostics (a test262 script passes values the lib's signatures do not admit, e.g. `{get: 1}`), a script goal.
 */
export const runnerOptions = (): Test262CompileOptions => ({
  ...preparedOptions(),
  skipSemanticDiagnostics: true,
  deferTopLevelInit: true,
  scriptGoal: true,
  inferModuleStrictArguments: false,
});
