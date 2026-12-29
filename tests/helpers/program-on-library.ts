// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runPreparedIrPipelinePresentation } from "../../src/compiler.js";
import type { CompiledLibrary } from "../../src/compiler/program-library.js";
import { REALM_LIBRARY_OPTIONS } from "../../src/test262/compile-realm-library.js";
import { compile, compileMulti, type Test262CompileOptions } from "../../src/test262/test262-prepared-entry.js";

// Library and program have one name, as two files of one folder tree may have.
const OPTIONS: Test262CompileOptions = { ...REALM_LIBRARY_OPTIONS, fileName: "test.js", scriptGoal: true };

const onLibrary =
  (library: CompiledLibrary | undefined): typeof runPreparedIrPipelinePresentation =>
  (input, aborts) =>
    runPreparedIrPipelinePresentation(input, aborts, library);

export const compileOnLibrary = (
  source: string,
  library: CompiledLibrary | undefined,
  options?: Partial<Test262CompileOptions>,
) => compile(source, { ...OPTIONS, ...options }, undefined, undefined, onLibrary(library));

/** Keep the compiler's module linker and evaluation order when a program uses a precompiled library. */
export const compileModulesOnLibrary = (
  files: Record<string, string>,
  entry: string,
  library: CompiledLibrary,
  options: Partial<Test262CompileOptions>,
) =>
  compileMulti(
    files,
    entry,
    { ...REALM_LIBRARY_OPTIONS, ...options, scriptGoal: false, moduleGoal: true },
    undefined,
    onLibrary(library),
  );
