// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The program that is left of a Python program when all is done that can be done at compile time: classes, dictionaries,
 * the configuration and the calls between modules. It is Python in the types that `code.ts` translates.
 */
import { parsePython } from "../parser.js";
import { PythonCompileError, refuse } from "../diagnostics.js";
import { RANDOM_MODULE } from "../library.js";
import type { Node, Statement } from "../syntax.js";
import { builtins } from "./builtins.js";
import { Ended, Raised } from "./errors.js";
import { Evaluator, positional } from "./evaluator.js";
import { type FindForeign, foreignModule } from "./foreign.js";
import { packageOf, parentOf } from "./imports.js";
import { libraryWith } from "./libraries.js";
import { mathModule } from "./math.js";
import { MEMORY_KERNELS } from "./memory-kernels.js";
import { type Accelerator, KERNELS, kernelModule, stagedModule, typedModule } from "./support.js";
import { FileScope } from "./scope.js";
import { isStandard } from "./standard/names.js";
import { runStatements } from "./statements.js";
import { Cells, type Dynamic, type Instance, ModuleObject, str, tuple, type Value } from "./values.js";

export interface SourceFile {
  readonly name: string;
  readonly text: string;
}

/** The file of the program that `import name` means. */
export type FindModule = (name: string) => SourceFile | undefined;

export interface ResidualProgram {
  readonly statements: readonly Statement[];
  /** The C of the kernels that it can call. */
  readonly kernels: ReadonlySet<string>;
  readonly callsKernels: boolean;
}

/** Lists of the residual program lose what the evaluation knows of their items, so a program that needs it does without. */
export function residualProgram(
  main: SourceFile,
  find: FindModule,
  accelerator?: Accelerator,
  findForeign?: FindForeign,
): ResidualProgram {
  try {
    return evaluatedWith(true, main, find, accelerator, findForeign);
  } catch (error) {
    if (!(error instanceof PythonCompileError)) throw error;
    try {
      return evaluatedWith(false, main, find, accelerator, findForeign);
    } catch (second) {
      // The first one knows more of what the program does.
      throw second instanceof PythonCompileError ? error : second;
    }
  }
}

function evaluatedWith(
  hasLaterLists: boolean,
  main: SourceFile,
  find: FindModule,
  accelerator: Accelerator | undefined,
  findForeign: FindForeign | undefined,
): ResidualProgram {
  const kernels = new Set([MEMORY_KERNELS]);
  const modules = new Cells();
  const start = { position: { line: 1, column: 1 } };

  const load = (name: string, file: SourceFile, isLibrary: boolean, at: Node): ModuleObject => {
    const packageName = packageOf(name === "__main__" ? "" : name, file.name);
    const cells: Cells = new Cells([
      ["__name__", str(name)],
      ["__package__", str(packageName)],
    ]);
    const module = new ModuleObject(name, cells, isLibrary ? "library" : "program", file.name);
    // Before it runs, because another module that it imports can ask for it.
    run.heap.set(modules, name, module);
    const scope = new FileScope(cells, file.name, isLibrary, packageName);
    try {
      run.inFile(scope, at, () =>
        runStatements(run, scope, isLibrary ? libraryCode(file.text) : parsePython(file.text)),
      );
    } catch (error) {
      // A program that goes on without it finds no half of it.
      if (error instanceof Raised) run.heap.delete(modules, name);
      throw error;
    }
    return module;
  };

  const findModule = (name: string, at: Node): ModuleObject | undefined => {
    const known = modules.get(name) as ModuleObject | undefined;
    if (known) return known;
    const parentName = parentOf(name);
    const parent = parentName ? run.importModule(parentName, at) : undefined;
    const library = libraryWith(name);
    if (library?.kernels) kernels.add(library.kernels);
    if (accelerator && library?.webgpuKernels) kernels.add(library.webgpuKernels);
    const own = library ? { name, text: library.modules.get(name)! } : find(name);
    const definitionOf = own ? undefined : findForeign?.(name);
    if (!own && !definitionOf) {
      if (parent?.origin === "library") refuse(`cannot import '${name}'`, at);
      if (parent ? parent.origin === "program" : !isStandard(name)) return undefined;
    }
    const module = own
      ? load(name, own, library !== undefined, at)
      : definitionOf
        ? foreignModule(name, definitionOf, () => run)
        : new ModuleObject(name, new Cells(), "absent");
    run.heap.set(modules, name, module);
    if (parent) run.heap.set(parent.cells, name.slice(parentName.length + 1), module);
    if (library && module.cells.has("_begin_loop")) run.memory = loopMemory(run, module);
    return module;
  };

  const names = builtins(() => run);
  const run: Evaluator = new Evaluator(hasLaterLists, names, findModule, ({ name }, part, at) =>
    libraryWith(`${name}.${part}`) ? run.importModule(`${name}.${part}`, at) : undefined,
  );
  names.set("object", run.object);
  for (const [name, value] of run.importModule("builtins", start).cells)
    if (value.kind === "class") names.set(name, value);
  modules.set("math", new ModuleObject("math", new Cells(mathModule(() => run)), "library"));
  modules.set(
    "_kernels",
    kernelModule("kernel_", () => run, kernels),
  );
  modules.set(
    "_webgpu",
    kernelModule("webgpu_", () => run, kernels),
  );
  modules.set(
    "_twister",
    typedModule(RANDOM_MODULE, () => run),
  );
  modules.set(
    "_staged",
    stagedModule(() => run, accelerator),
  );
  try {
    load("__main__", main, false, start);
  } catch (error) {
    if (error instanceof Raised) run.raiseLater(error);
    else if (!(error instanceof Ended)) throw error;
  }
  return { statements: run.residual.program(), kernels, callsKernels: run.residual.uses(KERNELS) };
}

const parsed = new Map<string, readonly Statement[]>();

/** The code of a library's module, which is read once however many programs are compiled. */
function libraryCode(text: string): readonly Statement[] {
  let code = parsed.get(text);
  if (!code) parsed.set(text, (code = parsePython(text)));
  return code;
}

function loopMemory(run: Evaluator, { cells }: ModuleObject): Evaluator["memory"] {
  return {
    begin: (at) => run.call(cells.get("_begin_loop")!, positional(), at),
    storageOf: (tensor) => tensor.cells.get("_storage") as Dynamic,
    settle: (start: Value, kept: readonly Instance[], at) =>
      run.iterate(run.call(cells.get("_settle")!, positional(start, tuple(kept)), at), at) as readonly Instance[],
  };
}
