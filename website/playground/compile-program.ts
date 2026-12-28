// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isPythonFile } from "../../src/compiler/python-files.js";
import { withPythonModules } from "../../src/compiler/python-modules.js";
import { compile, compileMulti, type CompileOptions, type CompileResult } from "../../src/index.js";

/** Whether `entry` is all of the program and stands for itself, as a script does. */
const isLoneScript = (sources: Readonly<Record<string, string>>, entry: string): boolean =>
  Object.keys(sources).length === 1 && !isPythonFile(entry);

/** Compiles the files of `sources`, of which `entry` starts the program. */
export const compileProgram = (
  sources: Readonly<Record<string, string>>,
  entry: string,
  options: CompileOptions,
): Promise<CompileResult> =>
  isLoneScript(sources, entry) ? compile(sources[entry]!, options) : compileMulti({ ...sources }, entry, options);

/** Extra declarations for TypeScript calls into Python. Keep compiler imports behind the editor's first compile. */
export async function pythonTypeFiles(files: Record<string, string>, entry: string): Promise<[string, string][]> {
  const paths = Object.keys(files);
  if (!paths.some(isPythonFile) || paths.every(isPythonFile)) return [];
  const { program } = await withPythonModules({ files, entry });
  return Object.entries(program.files).filter(([path]) => !(path in files));
}
