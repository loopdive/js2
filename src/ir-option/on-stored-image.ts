// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { holdsNodeLibrary } from "../compiler/console-library.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { DEFERRING_GLOBALS, RUNS_LATER } from "../compiler/global-libraries.js";
import { intlLibrary } from "../compiler/intl-library.js";
import { CONSOLE_IMAGE, INTL_IMAGE, type LibraryImageSource, WEB_IMAGE } from "../compiler/library-image.js";
import { filesOnImage, NODE_IMAGE, NODE_LIBRARY, NODE_ON_IMAGE } from "../compiler/node-image.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import { obtainableGlobals } from "../compiler/run-time-names.js";
import { demandedLibraries, type SourceSupply } from "../compiler/realm-library-supply.js";
import type { CompileError, CompileResult } from "../index.js";
import type { ProgramFiles } from "../node-library/module-files.js";
import { suppliesOf, type Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { ts } from "../ts-api.js";
import { compiledLibrary, hasLibraryStore, storedLibrary } from "./compiled-library-store.js";
import { ownSources } from "./javascript-program.js";
import type { LibraryLink } from "../shared/contracts/library-link.js";

/**
 * Whether a program can obtain a timer without a name that tells: the host could not resume it (`mayRunLater`). Only on
 * the image is there a timer that the program does not name.
 */
const hidesTimers = (own: readonly ts.SourceFile[], checker: ts.TypeChecker): boolean =>
  !own.some(({ text }) => RUNS_LATER.test(text)) && [...DEFERRING_GLOBALS].some(obtainableGlobals(own, checker));

/** The libraries that the program needs beside its own files. */
export const librariesOf = (ast: MultiTypedAST): readonly SourceSupply[] =>
  demandedLibraries(suppliesOf({}, intlLibrary(ast, []), false), ast, !ts.isExternalModule(ast.entryFile), []).sources;

/** The smallest image that holds the `libraries` a program needs, if any. */
export function imageFor(ast: MultiTypedAST, libraries: readonly SourceSupply[]): LibraryImageSource | undefined {
  if (libraries.length === 0) return CONSOLE_IMAGE;
  if (hidesTimers(ownSources(ast), ast.checker)) return undefined;
  return [WEB_IMAGE, INTL_IMAGE].find(({ holds }) => libraries.every(({ library }) => holds.includes(library.name)));
}

/** What the compile of a program on images has beside that of any other. */
export type OnImage = Pick<Test262CompileOptions, "libraryImages" | "realmLibraries" | "needsImage"> & {
  /** The files that stand in place of the program's own of the same names. */
  readonly files?: Readonly<Record<string, string>>;
  /** What is on the image may leave the host something to run later, also where the program's own text does not. */
  readonly waits?: boolean;
};

export interface QuickCompile {
  readonly result: CompileResult;
  /** Of the build itself, by the names that the checker gives the files. */
  readonly warnings: readonly CompileError[];
  /** (#10129) What the compiles of the program's parts before the last warned of, at the places in the user's files. */
  readonly partWarnings?: readonly CompileError[];
}
type CompileWith = (onImage: OnImage) => Promise<CompileResult>;

export const slowerBuild = ({ entryFile }: MultiTypedAST, message: string): CompileError[] => [
  { message, line: 1, column: 1, severity: "warning", file: entryFile.fileName },
];

/** What the compile of a program on Node's `library` has, and what `parts` say of it. */
const onNode = (library: CompiledLibrary, parts: Pick<OnImage, "files" | "waits">): OnImage => ({
  ...parts,
  realmLibraries: [NODE_ON_IMAGE],
  libraryImages: [{ source: NODE_IMAGE, load: () => library }],
  needsImage: true,
});

/** (#10012) The same for a command whose modules of Node are the library's. It waits for its timers itself. */
export const onCommandLibrary = ({ library, setsUpProcess }: NonNullable<ProgramFiles["onCompiledLibrary"]>): OnImage =>
  onNode(library, { files: filesOnImage(setsUpProcess) });

/** (#9294) On Node's library, where the store has it: to compile that takes minutes and more memory than a process has. */
async function compileOnNode(
  ast: MultiTypedAST,
  compileWith: CompileWith,
  library: CompiledLibrary,
): Promise<QuickCompile> {
  const quick = await compileWith(onNode(library, { files: filesOnImage(), waits: true }));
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
  const library = await compiledLibrary(source).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    warnings = slowerBuild(ast, `A compiled library cannot be made, so this build takes longer (${reason}).`);
    return undefined;
  });
  const libraryImages = library && [{ source, load: () => library }];
  return { result: await compileWith({ libraryImages }), warnings };
}

/**
 * (#9263) The compile of a program with a compiled image of libraries, where there is a library store and the program
 * may print objects, need (#9828) a class of the web platform, (#9858) `Intl` or `Temporal`, or (#9294) import a module of
 * Node. A program that needs more than that, or as `fitsNone` says, is compiled as ever. The result
 * stays the object the compiler made: what is known about it (`requiredPreparedUnsupportedCode`) hangs on that.
 */
export async function compileOnStoredImage(
  ast: MultiTypedAST,
  fitsNone: boolean,
  libraryLink: LibraryLink | undefined,
  compileWith: CompileWith,
): Promise<QuickCompile> {
  // (#9862) Who asks for a link gets it without a store too.
  if (!fitsNone && (libraryLink ? libraryLink !== "whole-program" : hasLibraryStore())) {
    if (holdsNodeLibrary(ast)) {
      // What wakes a program is exported by its entry, which makes a module of a script.
      const library = ts.isExternalModule(ast.entryFile) ? storedLibrary(NODE_LIBRARY) : undefined;
      if (library) return compileOnNode(ast, compileWith, library);
      return { result: await compileWith({}), warnings: [] };
    }
    const source = imageFor(ast, librariesOf(ast));
    // The console's library alone pays only for a program that may print objects.
    if (source && (source !== CONSOLE_IMAGE || mayPrintObjects(ast.sourceFiles, ast.checker)))
      return compileOn(source, ast, compileWith);
  }
  return { result: await compileWith({}), warnings: [] };
}
