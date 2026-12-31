// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8759) A realm library compiled as the test262 runner compiles its files, so that each of them can be on top of it. */
import { compilePreparedLibrary, type runPreparedIrPipelinePresentation } from "../compiler.js";
import { encodeLibrary } from "../compiler/program-library.js";
import { markBuiltinSource } from "../ir/realm-library/program-parts.js";
import { compile, type Test262CompileOptions } from "./test262-prepared-entry.js";

/** What a library and the programs on it have in common, beside being a Module. */
export const REALM_LIBRARY_OPTIONS: Test262CompileOptions = {
  fileName: "library.js",
  allowJs: true,
  target: "standalone",
  scriptGoal: false,
  sharesRealm: true,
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
  // What a library does not read itself, a program may.
  const keepAll = (files: Record<string, string>) => files;
  // The entry presents programs only, so a library leaves it as an exception.
  const stop = new Error("the library is compiled");
  const pipeline: typeof runPreparedIrPipelinePresentation = (input) => {
    input.userSourceFiles.forEach(markBuiltinSource);
    result = compilePreparedLibrary(input);
    throw stop;
  };
  const compiled = await compile(source, { ...REALM_LIBRARY_OPTIONS, ...options }, keepAll, undefined, pipeline).catch((error) => {
    if (error !== stop) throw error;
  });
  if (result?.kind !== "library")
    throw new Error(`no library: ${JSON.stringify(result ?? compiled?.errors).slice(0, 1000)}`);
  return encodeLibrary(result.library);
}
