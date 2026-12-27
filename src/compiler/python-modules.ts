// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9504) The Python files that a program imports, each as a TypeScript module and the code that joins it. */
import type { ImportedPython } from "../frontend/python/imported/join.js";
import type { IrWholeProgramPreparationInput } from "../ir/prepared-program/program-preparation.js";
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import type { CompileResult } from "../index.js";
import { failResult } from "./output.js";
import { isPythonFile, type ProgramFiles } from "./python-files.js";

/** A Python file that cannot be compiled. */
interface PythonFailure {
  readonly message: string;
  readonly line: number;
  readonly column: number;
  readonly file: string;
}

interface WithPythonModules<Program> {
  readonly program: Program;
  readonly failures: readonly PythonFailure[];
  readonly joinSources?: IrWholeProgramPreparationInput["joinSources"];
}

/** `import "./stats.py"` finds the module under this name, as every import finds a file by its name without the type. */
const facadeName = (name: string): string => (isPythonFile(name) ? `${name}.ts` : name);

const moduleNameOf = (file: string): string => file.replace(/^.*\/|\.py$/g, "");

/** The frontend loads only for a program with a Python file. */
export async function withPythonModules<Program extends ProgramFiles & { readonly entry: string }>(
  program: Program,
): Promise<WithPythonModules<Program>> {
  const names = Object.keys(program.files).filter(isPythonFile);
  if (names.length === 0) return { program, failures: [] };
  const [{ importedPython }, { PythonCompileError }, { importedFile }] = await Promise.all([
    import("../frontend/python/imported/join.js"),
    import("../frontend/python/diagnostics.js"),
    import("./python-typescript.js"),
  ]);
  const files = { ...program.files };
  const failures: PythonFailure[] = [];
  const modules: { readonly fileName: string; readonly module: ImportedPython }[] = [];
  for (const file of names) {
    if (files[facadeName(file)] !== undefined) {
      const message = `'${facadeName(file)}' has the name of the module that stands for this file`;
      failures.push({ message, file, line: 1, column: 1 });
      continue;
    }
    try {
      const isEntry = normalizeMultiFileName(file) === normalizeMultiFileName(program.entry);
      const module = importedPython(
        files[file]!,
        (statement) => importedFile(statement, file, program),
        isEntry ? undefined : moduleNameOf(file),
      );
      delete files[file];
      files[facadeName(file)] = module.facade;
      modules.push({ fileName: normalizeMultiFileName(facadeName(file)).replace(/ts$/, "js"), module });
    } catch (error) {
      if (!(error instanceof PythonCompileError)) throw error;
      failures.push({ ...error.position, message: error.detail, file });
    }
  }
  const { resolutions } = program;
  const entry = facadeName(program.entry);
  return {
    program: { ...program, entry, files, ...(resolutions && { resolutions: facadeResolutions(resolutions) }) },
    failures,
    joinSources: (sources) => modules.reduce((joined, { module, fileName }) => module.join(joined, fileName), sources),
  };
}

const facadeResolutions = (resolutions: ProjectModuleResolutions): ProjectModuleResolutions =>
  Object.fromEntries(
    Object.entries(resolutions).map(([importer, edges]) => [
      facadeName(importer),
      Object.fromEntries(Object.entries(edges).map(([specifier, target]) => [specifier, facadeName(target)])),
    ]),
  );

/** The direct path's answer for a program with a Python file. */
export function refusedOnDirectPath(files: ProgramFiles["files"]): CompileResult | undefined {
  const file = Object.keys(files).find(isPythonFile);
  const message = "Only the IR path compiles Python files: leave out 'ir: false' (--no-ir)";
  return file === undefined ? undefined : failResult([{ message, file, line: 1, column: 1, severity: "error" }]);
}
