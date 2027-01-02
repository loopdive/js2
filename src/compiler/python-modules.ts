// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9504) The Python files that a program imports, each as a TypeScript module and the code that joins it. */
import type { ImportedPython, MakeKernels } from "../../packages/frontend-python/src/imported/join.js";
import type { KernelImage } from "../../packages/frontend-python/src/staged/kernel-code.js";
import type { FindForeign } from "../../packages/frontend-python/src/staged/foreign.js";
import type { FindModule, ResidualProgram } from "../../packages/frontend-python/src/staged/program.js";
import type { Accelerator } from "../../packages/frontend-python/src/staged/support.js";
import type { ImportedNames, Statement } from "../../packages/frontend-python/src/syntax.js";
import type { IrWholeProgramPreparationInput } from "../ir/prepared-program/program-preparation.js";
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { ts } from "../ts-api.js";
import { isPythonFile, moduleFinder, type ProgramFiles } from "./python-files.js";

/** A Python file that cannot be compiled. */
interface PythonFailure {
  readonly message: string;
  readonly line: number;
  readonly column: number;
  readonly file: string;
}

type PythonProgram = ProgramFiles & { readonly entry: string };

interface WithPythonModules<Program> {
  readonly program: Program;
  readonly failures: readonly PythonFailure[];
  /** `nameOf`: the name that a file of `program` has once its types are erased. */
  readonly joinSources?: (nameOf: (file: string) => string) => IrWholeProgramPreparationInput["joinSources"];
  /** What a program that is Python only in part needs for the kernels it calls. */
  readonly image?: KernelImage;
  /** (#9886) What the evaluation left of a program that calls the kernels of a library. No module stands for it. */
  readonly withKernels?: ResidualProgram;
}

/** `import "./stats.py"` finds the module under this name, as every import finds a file by its name without the type. */
const facadeName = (name: string): string => (isPythonFile(name) ? `${name}.ts` : name);

/** The module that the kernels of an evaluated program come from. */
const KERNELS = "_kernels";

const moduleNameOf = (file: string): string => file.replace(/^.*\/|\.py$/g, "");

/** The frontend loads only for a program with a Python file. */
export async function withPythonModules<Program extends PythonProgram>(
  program: Program,
  /** What `torch.accelerator` finds. */
  accelerator?: Accelerator,
): Promise<WithPythonModules<Program>> {
  const names = Object.keys(program.files).filter(isPythonFile);
  if (names.length === 0) return { program, failures: [] };
  const [{ importedPython }, { PythonCompileError }, { parsePython }, { importedFile, typeScriptFile }] =
    await Promise.all([
      import("../../packages/frontend-python/src/imported/join.js"),
      import("../../packages/frontend-python/src/diagnostics.js"),
      import("../../packages/frontend-python/src/parser.js"),
      import("./python-typescript.js"),
    ]);
  const failures: PythonFailure[] = [];
  /** What `make` answers for the file. Undefined: it cannot be compiled, and `failures` says why. */
  const attempt = <Made>(file: string, make: () => Made): Made | undefined => {
    try {
      return make();
    } catch (error) {
      if (!(error instanceof PythonCompileError)) throw error;
      failures.push({ ...error.position, message: error.detail, file: error.file ?? file });
      return undefined;
    }
  };
  const modules = new Map<string, ImportedPython>();
  const add = (file: string, statementsOf: () => readonly Statement[], kernels?: MakeKernels): void => {
    const isEntry = isSameFile(file, program.entry);
    const fileOf = (statement: ImportedNames) =>
      kernels && statement.module === KERNELS ? undefined : importedFile(statement, file, program);
    const module = attempt(file, () =>
      importedPython(statementsOf(), fileOf, isEntry ? undefined : moduleNameOf(file), kernels),
    );
    if (module) modules.set(file, module);
  };
  for (const file of names) {
    if (program.files[facadeName(file)] === undefined) add(file, () => parsePython(program.files[file]!));
    else {
      const message = `'${facadeName(file)}' has the name of the module that stands for this file`;
      failures.push({ message, file, line: 1, column: 1 });
    }
  }
  // (#9886) The evaluation takes programs without types and more of the language, but only if Python starts them.
  if (failures.length > 0 && isPythonFile(program.entry)) {
    const [{ residualProgram }, { compileKernels }] = await Promise.all([
      import("../../packages/frontend-python/src/staged/program.js"),
      import("./python-kernels.js"),
    ]);
    failures.length = 0;
    modules.clear();
    const { entry } = program;
    const foreignIn: FindForeign = (module) => {
      if (typeScriptFile({ module }, entry, program) === undefined) return undefined;
      return (name, { position }) =>
        importedFile({ kind: "from", module, names: [{ name, local: name, position }], position }, entry, program)
          .definitions[0]!;
    };
    const residual = attempt(entry, () =>
      residualProgram({ name: entry, text: program.files[entry]! }, moduleIn(program), accelerator, foreignIn),
    );
    const isAllPython = names.length === Object.keys(program.files).length;
    if (residual?.callsKernels && isAllPython) return { program, failures, withKernels: residual };
    if (residual)
      add(
        entry,
        () => residual.statements,
        residual.callsKernels ? (home) => compileKernels(home, residual.kernels) : undefined,
      );
  }
  return { ...withFacades(program, modules), image: modules.get(program.entry)?.image, failures };
}

/** The program with its facades in the place of its Python files, and the code that joins those. */
function withFacades<Program extends PythonProgram>(
  program: Program,
  modules: ReadonlyMap<string, ImportedPython>,
): Pick<WithPythonModules<Program>, "program" | "joinSources"> {
  const { resolutions } = program;
  const others = Object.entries(program.files).filter(([file]) => !isPythonFile(file));
  const facades = [...modules].map(([file, { facade }]) => [facadeName(file), facade]);
  const files = Object.fromEntries([...others, ...facades]);
  const entry = facadeName(program.entry);
  return {
    program: { ...program, entry, files, ...(resolutions && { resolutions: facadeResolutions(resolutions) }) },
    joinSources: (nameOf) => {
      const byName = new Map(
        [...modules].map(([file, module]) => [normalizeMultiFileName(nameOf(facadeName(file))), module]),
      );
      return {
        join: (sources) => [...byName].reduce((joined, [name, module]) => module.join(joined, name), sources),
        replacesBody: (fn) =>
          ts.isFunctionDeclaration(fn) && byName.get(fn.getSourceFile().fileName)?.places.has(fn.name!.text) === true,
      };
    },
  };
}

const isSameFile = (one: string, other: string): boolean =>
  normalizeMultiFileName(one) === normalizeMultiFileName(other);

/** Finds the module `a.b` beside the program's entry. */
export function moduleIn({ files, entry }: Pick<PythonProgram, "files" | "entry">): FindModule {
  const texts = new Map(Object.entries(files).map(([name, text]) => [normalizeMultiFileName(name), text]));
  return moduleFinder(
    [normalizeMultiFileName(entry).replace(/[^/]*$/, "")],
    (path) => texts.get(normalizeMultiFileName(path)),
    (path) => [...texts.keys()].some((name) => name.startsWith(path)),
  );
}

const facadeResolutions = (resolutions: ProjectModuleResolutions): ProjectModuleResolutions =>
  Object.fromEntries(
    Object.entries(resolutions).map(([importer, edges]) => [
      facadeName(importer),
      Object.fromEntries(Object.entries(edges).map(([specifier, target]) => [specifier, facadeName(target)])),
    ]),
  );
