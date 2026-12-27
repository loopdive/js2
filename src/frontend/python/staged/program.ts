// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The program that is left of a Python program when all is done that can be done at compile time: classes, dictionaries,
 * the configuration and the calls between modules. It is Python in the types that `code.ts` translates.
 */
import { parsePython } from "../parser.js";
import { refuse } from "../diagnostics.js";
import type { Node, Statement } from "../syntax.js";
import { builtins, mathModule } from "./builtins.js";
import { Raised } from "./errors.js";
import { Evaluator, type Live, positional } from "./evaluator.js";
import { type FindForeign, foreignModule } from "./foreign.js";
import { libraryWith } from "./libraries.js";
import { MEMORY_KERNELS } from "./memory-kernels.js";
import { TEXT_METHODS } from "./standard/text-methods.js";
import { textPartsModule } from "./text-methods.js";
import { type Accelerator, kernelModule, stagedModule } from "./support.js";
import { FileScope } from "./scope.js";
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

export interface Evaluation {
  readonly run: Evaluator;
  /** What Python gives a meaning in every module. */
  readonly names: Map<string, Value>;
  /** The C of the kernels that the libraries it has imported can call. */
  readonly kernels: ReadonlySet<string>;
  /** A module whose code has not run yet, and the names that this code sees. */
  open(
    name: string,
    fileName: string,
    isLibrary: boolean,
  ): { readonly module: ModuleObject; readonly scope: FileScope };
  load(name: string, file: SourceFile, isLibrary: boolean, at: Node): ModuleObject;
}

export const START: Node = { position: { line: 1, column: 1 } };

/** With `live` the code runs for good while it is evaluated, and leaves no program. */
export function evaluation(
  find: FindModule,
  accelerator?: Accelerator,
  live?: Live,
  findForeign?: FindForeign,
): Evaluation {
  const kernels = new Set([MEMORY_KERNELS]);
  const modules = new Cells();

  const open: Evaluation["open"] = (name, fileName, isLibrary) => {
    const cells: Cells = new Cells([["__name__", str(name)]]);
    const module = new ModuleObject(name, cells, isLibrary ? "library" : "program");
    return { module, scope: new FileScope(cells, fileName, isLibrary) };
  };

  const load: Evaluation["load"] = (name, file, isLibrary, at) => {
    const { module, scope } = open(name, file.name, isLibrary);
    // Before it runs, because another module that it imports can ask for it.
    run.heap.set(modules, name, module);
    try {
      run.inFile(scope, at, () =>
        runStatements(run, scope, isLibrary ? libraryCode(file.text) : parsePython(file.text)),
      );
    } catch (error) {
      run.heap.delete(modules, name);
      throw error;
    }
    return module;
  };

  const importModule = (name: string, at: Node): ModuleObject => {
    const known = modules.get(name) as ModuleObject | undefined;
    if (known) return known;
    const parent = name.includes(".") ? importModule(name.slice(0, name.lastIndexOf(".")), at) : undefined;
    const library = libraryWith(name);
    if (library?.kernels) kernels.add(library.kernels);
    if (accelerator && library?.webgpuKernels) kernels.add(library.webgpuKernels);
    const own = library ? { name, text: library.modules.get(name)! } : find(name);
    const definitionOf = own ? undefined : findForeign?.(name);
    if (!own && !definitionOf && parent && parent.origin !== "absent") refuse(`cannot import '${name}'`, at);
    if (!own && live) return refuse(`the module '${name}' is not supported`, at);
    const module = own
      ? load(name, own, library !== undefined, at)
      : definitionOf
        ? foreignModule(name, definitionOf, () => run)
        : new ModuleObject(name, new Cells(), "absent");
    run.heap.set(modules, name, module);
    if (parent) run.heap.set(parent.cells, name.slice(name.lastIndexOf(".") + 1), module);
    if (library && module.cells.has("_begin_loop")) run.memory = loopMemory(run, module);
    return module;
  };

  const names = builtins(() => run);
  const run: Evaluator = new Evaluator(
    names,
    importModule,
    ({ name }, part, at) => (libraryWith(`${name}.${part}`) ? importModule(`${name}.${part}`, at) : undefined),
    live,
  );
  names.set("object", run.object);
  for (const [name, value] of importModule("builtins", START).cells) if (value.kind === "class") names.set(name, value);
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
    "_staged",
    stagedModule(() => run, accelerator),
  );
  modules.set("_text_parts", textPartsModule());
  let textMethods: Cells | undefined;
  run.textMethods = () => {
    if (textMethods) return textMethods;
    // Not among the modules: a branch that asks first can be undone.
    const { module, scope } = open("_text_methods", "_text_methods", true);
    run.inFile(scope, START, () => runStatements(run, scope, libraryCode(TEXT_METHODS)));
    return (textMethods = module.cells);
  };
  return { run, names, kernels, open, load };
}

export function residualProgram(
  main: SourceFile,
  find: FindModule,
  accelerator?: Accelerator,
  findForeign?: FindForeign,
): ResidualProgram {
  const { run, kernels, load } = evaluation(find, accelerator, undefined, findForeign);
  try {
    load("__main__", main, false, START);
  } catch (error) {
    if (!(error instanceof Raised)) throw error;
    run.raiseLater(error);
  }
  return { statements: run.residual.program(), kernels, callsKernels: run.residual.kernels.size > 0 };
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
