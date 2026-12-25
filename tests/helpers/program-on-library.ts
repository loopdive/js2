// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { compilePreparedLibrary, runPreparedIrPipelinePresentation } from "../../src/compiler.js";
import { encodeLibrary, type CompiledLibrary } from "../../src/compiler/program-library.js";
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

type Pipeline = typeof runPreparedIrPipelinePresentation;

export const compileOnLibrary = (
  source: string,
  library: CompiledLibrary | undefined,
  options?: Partial<Test262CompileOptions>,
) => {
  const pipeline: Pipeline = (input, aborts) => runPreparedIrPipelinePresentation(input, aborts, library);
  return compile(source, { ...OPTIONS, ...options }, undefined, undefined, pipeline);
};

/** What a library does not read itself, a program may. */
const keepAll = (files: Record<string, string>) => files;

/** The stored form. The test entry only presents programs, so a library leaves it as an exception. */
export async function compileLibrary(source: string, options?: Partial<Test262CompileOptions>): Promise<Uint8Array> {
  let result: ReturnType<typeof compilePreparedLibrary> | undefined;
  const stop = new Error("the library is compiled");
  const pipeline: Pipeline = (input) => {
    result = compilePreparedLibrary(input);
    throw stop;
  };
  const compiled = await compile(source, { ...OPTIONS, ...options }, keepAll, undefined, pipeline).catch((error) => {
    if (error !== stop) throw error;
  });
  if (result?.kind !== "library")
    throw new Error(`no library: ${JSON.stringify(result ?? compiled?.errors).slice(0, 1000)}`);
  return encodeLibrary(result.library);
}
