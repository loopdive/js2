// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runPreparedIrPipelinePresentation } from "../../src/compiler.js";
import type { CompiledLibrary } from "../../src/compiler/program-library.js";
import { REALM_LIBRARY_OPTIONS } from "../../src/test262/compile-realm-library.js";
import { compile, type Test262CompileOptions } from "../../src/test262/test262-prepared-entry.js";

// Library and program have one name, as two files of one folder tree may have.
const OPTIONS: Test262CompileOptions = { ...REALM_LIBRARY_OPTIONS, fileName: "test.js", scriptGoal: true };

export const compileOnLibrary = (
  source: string,
  library: CompiledLibrary | undefined,
  options?: Partial<Test262CompileOptions>,
) => {
  const pipeline: typeof runPreparedIrPipelinePresentation = (input, aborts) =>
    runPreparedIrPipelinePresentation(input, aborts, library);
  return compile(source, { ...OPTIONS, ...options }, undefined, undefined, pipeline);
};
