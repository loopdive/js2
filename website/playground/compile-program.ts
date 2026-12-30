// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isPythonFile } from "../../src/compiler/python-files.js";
import { createIncrementalCompiler, type CompileOptions, type CompileResult } from "../../src/index.js";

const compiler = createIncrementalCompiler();

/** Whether `entry` is all of the program and stands for itself, as a script does. */
export const isLoneScript = (sources: Readonly<Record<string, string>>, entry: string): boolean =>
  Object.keys(sources).length === 1 && !isPythonFile(entry);

/** Compiles the files of `sources`, of which `entry` starts the program. */
export const compileProgram = (
  sources: Readonly<Record<string, string>>,
  entry: string,
  options: CompileOptions,
): Promise<CompileResult> =>
  isLoneScript(sources, entry)
    ? compiler.compile(sources[entry]!, { jsHost: true, ...options })
    : compiler.compileMulti({ ...sources }, entry, options);
