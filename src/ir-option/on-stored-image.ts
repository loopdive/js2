// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { holdsNodeLibrary } from "../compiler/console-library.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { DEFERRING_GLOBALS, LIBRARY_GLOBALS, RUNS_LATER } from "../compiler/global-libraries.js";
import { CONSOLE_IMAGE, type LibraryImageSource, WEB_IMAGE } from "../compiler/library-image.js";
import { filesOnImage, NODE_COMMAND_LIBRARY, NODE_IMAGE, NODE_LIBRARY, NODE_ON_IMAGE } from "../compiler/node-image.js";
import { obtainableGlobals, spelledNames } from "../compiler/run-time-names.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import type { CompileError, CompileResult } from "../index.js";
import type { Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { ts } from "../ts-api.js";
import { compiledLibrary, hasLibraryStore, storedLibrary } from "./compiled-library-store.js";
import { ownSources } from "./javascript-program.js";

/** The globals whose library no image holds. */
const NEED_MORE = [...LIBRARY_GLOBALS].filter((name) => !WEB_IMAGE.globals.includes(name));

/**
 * Whether a program can obtain a timer without a name that tells: the host could not resume it (`mayRunLater`). Only on
 * the image is there a timer that the program does not name.
 */
const hidesTimers = (own: readonly ts.SourceFile[], checker: ts.TypeChecker): boolean =>
  !own.some(({ text }) => RUNS_LATER.test(text)) && [...DEFERRING_GLOBALS].some(obtainableGlobals(own, checker));

/** The smallest image a program can use, if any: by the names it has, and by whether it may print objects. */
function imageFor(ast: MultiTypedAST): LibraryImageSource | undefined {
  const { sourceFiles, checker } = ast;
  const own = ownSources(ast);
  const names = spelledNames(own);
  if (NEED_MORE.some((name) => names.has(name))) return undefined;
  if (WEB_IMAGE.globals.some((name) => names.has(name))) return hidesTimers(own, checker) ? undefined : WEB_IMAGE;
  return mayPrintObjects(sourceFiles, checker) ? CONSOLE_IMAGE : undefined;
}

/** What the compile of a program on images has beside that of any other. */
export type OnImage = Pick<Test262CompileOptions, "libraryImages" | "realmLibraries" | "needsImage"> & {
  /** The files that stand in place of the program's own of the same names. */
  readonly files?: Readonly<Record<string, string>>;
  /** What is on the image may leave the host something to run later, also where the program's own text does not. */
  readonly waits?: boolean;
};

interface QuickCompile {
  readonly result: CompileResult;
  readonly warnings: readonly CompileError[];
}
type CompileWith = (onImage: OnImage) => Promise<CompileResult>;

const slowerBuild = ({ entryFile }: MultiTypedAST, message: string): CompileError[] => [
  { message, line: 1, column: 1, severity: "warning", file: entryFile.fileName },
];

/** (#9294) On Node's library, where the store has it: to compile that takes minutes and more memory than a process has. */
async function compileOnNode(
  ast: MultiTypedAST,
  compileWith: CompileWith,
  { library, ...parts }: { readonly library: CompiledLibrary } & Pick<OnImage, "files" | "waits">,
): Promise<QuickCompile> {
  const quick = await compileWith({
    ...parts,
    realmLibraries: [NODE_ON_IMAGE],
    libraryImages: [{ source: NODE_IMAGE, load: () => library }],
    needsImage: true,
  });
  if (quick.success) return { result: quick, warnings: [] };
  const result = await compileWith({});
  // What the program's own fault is, that compile says too.
  return { result, warnings: result.success ? slowerBuild(ast, quick.errors[0]!.message) : [] };
}

/** On the image of `source`, whose library this build makes where the store lacks it. */
async function compileOn(
  source: LibraryImageSource,
  ast: MultiTypedAST,
  compileWith: CompileWith,
): Promise<QuickCompile> {
  let warnings: CompileError[] = [];
  const library = await compiledLibrary(source.text).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    warnings = slowerBuild(ast, `A compiled library cannot be made, so this build takes longer (${reason}).`);
    return undefined;
  });
  const libraryImages = library && [{ source, load: () => library }];
  return { result: await compileWith({ libraryImages }), warnings };
}

/**
 * (#9263) The compile of a program with a compiled image of libraries, where there is a library store and the program
 * may print objects, (#9828) need a class of the web platform or (#9294) import a module of Node. A program that needs more than that, by the
 * names it uses or as `fitsNone` says, is compiled as ever. The result stays the object the compiler made: what is known
 * about it (`requiredPreparedUnsupportedCode`) hangs on that.
 */
export async function compileOnStoredImage(
  ast: MultiTypedAST,
  fitsNone: boolean,
  compileWith: CompileWith,
): Promise<QuickCompile> {
  if (!fitsNone && hasLibraryStore()) {
    if (holdsNodeLibrary(ast)) {
      // What wakes a program is exported by its entry, which makes a module of a script.
      const library = ts.isExternalModule(ast.entryFile) ? storedLibrary(NODE_LIBRARY) : undefined;
      if (library) return compileOnNode(ast, compileWith, { library, files: filesOnImage(), waits: true });
      return { result: await compileWith({}), warnings: [] };
    }
    const source = imageFor(ast);
    if (source) return compileOn(source, ast, compileWith);
  }
  return { result: await compileWith({}), warnings: [] };
}

/** (#10012) Node's library for WASI commands. It is read once for a compile, and only where a program needs it. */
export class CommandLibrary {
  #library: CompiledLibrary | undefined;

  /** `isFitting`: whether the options of the program allow one. */
  constructor(private readonly isFitting: boolean) {}

  readonly isThere = (): boolean => {
    if (this.isFitting) this.#library ??= storedLibrary(NODE_COMMAND_LIBRARY);
    return this.#library !== undefined;
  };

  /** The compile of a command whose modules of Node are the library's. It waits for its timers itself. */
  compile(ast: MultiTypedAST, compileWith: CompileWith, setsUpProcess: boolean): Promise<QuickCompile> {
    return compileOnNode(ast, compileWith, { library: this.#library!, files: filesOnImage(setsUpProcess) });
  }
}
