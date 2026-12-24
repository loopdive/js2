// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runPreparedIrPipelinePresentation } from "../../src/compiler.js";
import type { CompiledLibrary } from "../../src/compiler/program-library.js";
import { compile, type Test262CompileOptions } from "../../src/test262/test262-prepared-entry.js";

const OPTIONS = {
  // Library and program have one name, as two files of one folder tree may have.
  fileName: "test.js",
  allowJs: true,
  target: "standalone",
  scriptGoal: true,
  skipSemanticDiagnostics: true,
  sourceMap: false,
  emitWat: false,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
} as Test262CompileOptions;

export const compileOnLibrary = (
  source: string,
  library: CompiledLibrary | undefined,
  options?: Partial<Test262CompileOptions>,
) => {
  const pipeline: typeof runPreparedIrPipelinePresentation = (input, aborts) =>
    runPreparedIrPipelinePresentation(input, aborts, library);
  return compile(source, { ...OPTIONS, ...options }, undefined, undefined, pipeline);
};
