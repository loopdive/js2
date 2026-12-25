// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9504) The Python files that a program imports, each as a TypeScript module and the code that joins it. */
import type { ImportedPython } from "../frontend/python/imported/join.js";
import type { IrWholeProgramPreparationInput } from "../ir/prepared-program/program-preparation.js";
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";

interface ProgramFiles {
  readonly files: Readonly<Record<string, string>>;
  readonly resolutions?: ProjectModuleResolutions;
}

/** A Python file that cannot be compiled. */
export interface PythonFailure {
  readonly message: string;
  readonly line: number;
  readonly column: number;
  readonly file: string;
}

export interface WithPythonModules<Program> {
  readonly program: Program;
  readonly failures: readonly PythonFailure[];
  readonly joinSources?: IrWholeProgramPreparationInput["joinSources"];
}

const isPython = (name: string): boolean => name.endsWith(".py");
/** `import "./stats.py"` finds the module under this name, as every import finds a file by its name without the type. */
const facadeName = (name: string): string => (isPython(name) ? `${name}.ts` : name);

/** The frontend loads only for a program with a Python file. */
export async function withPythonModules<Program extends ProgramFiles>(
  program: Program,
): Promise<WithPythonModules<Program>> {
  const names = Object.keys(program.files).filter(isPython);
  if (names.length === 0) return { program, failures: [] };
  const [{ importedPython }, { PythonCompileError }] = await Promise.all([
    import("../frontend/python/imported/join.js"),
    import("../frontend/python/diagnostics.js"),
  ]);
  const files = { ...program.files };
  const failures: PythonFailure[] = [];
  const modules: { readonly fileName: string; readonly module: ImportedPython }[] = [];
  for (const file of names) {
    try {
      const module = importedPython(files[file]!);
      delete files[file];
      files[facadeName(file)] = module.facade;
      modules.push({ fileName: normalizeMultiFileName(facadeName(file)).replace(/ts$/, "js"), module });
    } catch (error) {
      if (!(error instanceof PythonCompileError)) throw error;
      failures.push({ ...error.position, message: error.detail, file });
    }
  }
  const { resolutions } = program;
  return {
    program: { ...program, files, ...(resolutions && { resolutions: facadeResolutions(resolutions) }) },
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
