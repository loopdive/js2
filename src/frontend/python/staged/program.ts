// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The program that is left of a Python program when all is done that can be done at compile time: classes, dictionaries,
 * the configuration and the calls between modules. It is Python in the types that `code.ts` translates.
 */
import { parsePython } from "../parser.js";
import { PythonCompileError, refuse } from "../diagnostics.js";
import { libraryCode as typedCode, RANDOM_MODULE } from "../library.js";
import type { Node, Statement } from "../syntax.js";
import { builtins } from "./builtins.js";
import { Ended, NeedsFirstPass, Raised } from "./errors.js";
import { isSubclass } from "./attributes.js";
import { Evaluator, type Live, type LoopMemory, positional } from "./evaluator.js";
import { type FindForeign, foreignModule } from "./foreign.js";
import { packageOf, parentOf } from "./imports.js";
import { libraryWith } from "./libraries.js";
import { mathModule } from "./math.js";
import { codecModule } from "./standard/codecs.js";
import { MEMORY_KERNELS } from "./memory-kernels.js";
import { TEXT_METHODS } from "./standard/text-methods.js";
import { textPartsModule } from "./text-methods.js";
import { type Accelerator, KERNELS, kernelModule, stagedModule, typedModule } from "./support.js";
import { FileScope } from "./scope.js";
import { OPTIONAL_ACCELERATORS, ORIGINALS } from "./standard/library.js";
import { isStandard, isStandardCodec } from "./standard/names.js";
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

interface Setting {
  readonly find: FindModule;
  readonly accelerator?: Accelerator;
  readonly findForeign?: FindForeign;
  /** The code runs for good while it is evaluated, and leaves no program. */
  readonly live?: Live;
  readonly hasLaterLists?: boolean;
  /** The loops that set something in their first pass which is needed behind them. */
  readonly firstPassAhead?: ReadonlySet<Node>;
  readonly parse?: (text: string) => readonly Statement[];
}

export function evaluation({
  find,
  accelerator,
  findForeign,
  live,
  hasLaterLists = false,
  firstPassAhead = new Set(),
  parse = parsePython,
}: Setting): Evaluation {
  const kernels = new Set([MEMORY_KERNELS]);
  const modules = new Cells();

  const open: Evaluation["open"] = (name, fileName, isLibrary) => {
    const packageName = packageOf(name === "__main__" ? "" : name, fileName);
    const cells: Cells = new Cells([
      ["__name__", str(name)],
      ["__package__", str(packageName)],
    ]);
    const module = new ModuleObject(name, cells, isLibrary ? "library" : "program", fileName);
    return { module, scope: new FileScope(cells, fileName, isLibrary, packageName) };
  };

  const load: Evaluation["load"] = (name, file, isLibrary, at) => {
    const { module, scope } = open(name, file.name, isLibrary);
    // Before it runs, because another module that it imports can ask for it.
    run.heap.set(modules, name, module);
    try {
      run.inFile(scope, at, () => runStatements(run, scope, (isLibrary ? libraryCode : parse)(file.text)));
    } catch (error) {
      // A program that goes on without it finds no half of it.
      run.heap.delete(modules, name);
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
    for (const text of library?.kernels ?? []) kernels.add(text);
    if (accelerator && library?.webgpuKernels) kernels.add(library.webgpuKernels);
    const file = library ? { name, text: library.modules.get(name)! } : find(name);
    const definitionOf = file ? undefined : findForeign?.(name);
    const own = file ?? (definitionOf ? undefined : ORIGINALS.get(name));
    if (!own && !definitionOf) {
      if (isStandardCodec(name)) refuse(`the codec '${name}' is not supplied`, at);
      if (OPTIONAL_ACCELERATORS.has(name)) return undefined;
      if (parent?.origin === "library") refuse(`cannot import '${name}'`, at);
      if (parent ? parent.origin === "program" : !isStandard(name)) return undefined;
      if (live && !run.isInLibrary) refuse(`the module '${name}' is not supported`, at);
    }
    const module = own
      ? load(name, own, library !== undefined, at)
      : definitionOf
        ? foreignModule(name, definitionOf, () => run)
        : new ModuleObject(name, new Cells(), "absent");
    run.heap.set(modules, name, module);
    if (parent) run.heap.set(parent.cells, name.slice(parentName.length + 1), module);
    if (library && module.cells.has("_begin_loop")) run.memories.push(loopMemory(run, module));
    return module;
  };

  /** A session runs the code that a compiled program calls. */
  const twister = (host: Live): ModuleObject => {
    const { module, scope } = open("_twister", "_twister", true);
    const name = "_random_bits";
    module.cells.set(name, { kind: "builtin", name, call: (_, at) => host.kernel(name, at) });
    run.inFile(scope, START, () => runStatements(run, scope, typedCode(RANDOM_MODULE)!));
    return module;
  };

  const names = builtins(() => run);
  const run: Evaluator = new Evaluator(
    hasLaterLists,
    names,
    findModule,
    ({ name }, part, at) => (libraryWith(`${name}.${part}`) ? run.importModule(`${name}.${part}`, at) : undefined),
    firstPassAhead,
    live,
  );
  names.set("object", run.object);
  names.set("NotImplemented", { kind: "NotImplementedType" });
  const inPython = run.importModule("builtins", START).cells;
  for (const [name, value] of inPython) if (value.kind === "class") names.set(name, value);
  for (const [name, value] of names) if (!inPython.has(name)) inPython.set(name, value);
  modules.set("_codecs", codecModule(run));
  modules.set(
    "sys",
    new ModuleObject(
      "sys",
      new Cells([
        ["byteorder", str("little")],
        ["platform", str("wasi")],
      ]),
      "library",
    ),
  );
  modules.set("math", new ModuleObject("math", new Cells(mathModule(() => run)), "library"));
  modules.set(
    "_kernels",
    kernelModule("kernel_", () => run, kernels),
  );
  modules.set(
    "_webgpu",
    kernelModule("webgpu_", () => run, kernels),
  );
  modules.set("_twister", live ? twister(live) : typedModule(RANDOM_MODULE, () => run));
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

/** Lists of the residual program lose what the evaluation knows of their items, so a program that needs it does without. */
export function residualProgram(
  main: SourceFile,
  find: FindModule,
  accelerator?: Accelerator,
  findForeign?: FindForeign,
): ResidualProgram {
  const setting = { find, accelerator, findForeign };
  try {
    return evaluatedWith(main, { ...setting, hasLaterLists: true });
  } catch (error) {
    if (!(error instanceof PythonCompileError)) throw error;
    try {
      return evaluatedWith(main, setting);
    } catch (second) {
      // The first one knows more of what the program does.
      throw second instanceof PythonCompileError ? error : second;
    }
  }
}

/** Starts again with the first pass of a loop ahead of it, where the loop needs that. */
function evaluatedWith(main: SourceFile, setting: Setting): ResidualProgram {
  const firstPassAhead = new Set<Node>();
  // The attempts name loops by their nodes, so they share these.
  const known = new Map<string, readonly Statement[]>();
  const parse = (text: string): readonly Statement[] => codeOf(known, text);
  for (;;)
    try {
      return evaluated(main, { ...setting, firstPassAhead, parse });
    } catch (error) {
      if (!(error instanceof NeedsFirstPass)) throw error;
      firstPassAhead.add(error.loop);
    }
}

function evaluated(main: SourceFile, setting: Setting): ResidualProgram {
  const { run, kernels, load } = evaluation(setting);
  try {
    load("__main__", main, false, START);
  } catch (error) {
    if (error instanceof Raised) run.raiseLater(error);
    else if (!(error instanceof Ended)) throw error;
  }
  return { statements: run.residual.program(), kernels, callsKernels: run.residual.uses(KERNELS) };
}

const parsed = new Map<string, readonly Statement[]>();

/** The code of a library's module, which is read once however many programs are compiled. */
const libraryCode = (text: string): readonly Statement[] => codeOf(parsed, text);

function codeOf(known: Map<string, readonly Statement[]>, text: string): readonly Statement[] {
  let code = known.get(text);
  if (!code) known.set(text, (code = parsePython(text)));
  return code;
}

function loopMemory(run: Evaluator, { cells }: ModuleObject): LoopMemory {
  return {
    owns: ({ type }) => isSubclass(type, cells.get("_IN_LOOPS")!),
    begin: (at) => run.call(cells.get("_begin_loop")!, positional(), at),
    storageOf: (tensor) => tensor.cells.get("_storage") as Dynamic,
    settle: (start: Value, kept: readonly Instance[], at) =>
      run.iterate(run.call(cells.get("_settle")!, positional(start, tuple(kept)), at), at) as readonly Instance[],
  };
}
