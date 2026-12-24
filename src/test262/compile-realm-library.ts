// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8759) A realm library compiled as the test262 runner compiles its files, so that each of them can be on top of it. */
import { compilePreparedLibrary, type runPreparedIrPipelinePresentation } from "../compiler.js";
import { encodeLibrary } from "../compiler/program-library.js";
import { compile, type Test262CompileOptions } from "./test262-prepared-entry.js";

const OPTIONS: Test262CompileOptions = {
  fileName: "library.js",
  allowJs: true,
  target: "standalone",
  scriptGoal: false,
  skipSemanticDiagnostics: true,
  sourceMap: false,
  emitWat: false,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
};

/** The stored form (`decodeLibrary`) of the Module `source`. */
export async function compileRealmLibrary(
  source: string,
  options?: Partial<Test262CompileOptions>,
): Promise<Uint8Array> {
  let result: ReturnType<typeof compilePreparedLibrary> | undefined;
  // The entry presents programs only, so a library leaves it as an exception.
  const stop = new Error("the library is compiled");
  const pipeline: typeof runPreparedIrPipelinePresentation = (input) => {
    result = compilePreparedLibrary(input);
    throw stop;
  };
  const compiled = await compile(source, { ...OPTIONS, ...options }, undefined, undefined, pipeline).catch((error) => {
    if (error !== stop) throw error;
  });
  if (result?.kind !== "library")
    throw new Error(`no library: ${JSON.stringify(result ?? compiled?.errors).slice(0, 1000)}`);
  return encodeLibrary(result.library);
}
