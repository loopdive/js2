// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { DEFERRING_GLOBALS, LIBRARY_GLOBALS, RUNS_LATER } from "../compiler/global-libraries.js";
import { CONSOLE_IMAGE, type LibraryImage, type LibraryImageSource, WEB_IMAGE } from "../compiler/library-image.js";
import { spelledNames, obtainableGlobals } from "../compiler/run-time-names.js";
import type { CompileError, CompileResult } from "../index.js";
import type { ts } from "../ts-api.js";
import type { LibraryLink } from "../shared/contracts/library-link.js";
import { compiledLibrary, ensureLibraryStore } from "./compiled-library-store.js";

/** The globals whose library no image holds. */
const NEED_MORE = [...LIBRARY_GLOBALS].filter((name) => !WEB_IMAGE.globals.includes(name));

/**
 * Whether a program can obtain a timer without a name that tells: the host could not resume it (`mayRunLater`). Only on
 * the image is there a timer that the program does not name.
 */
const hidesTimers = (own: readonly ts.SourceFile[], checker: ts.TypeChecker): boolean =>
  !own.some(({ text }) => RUNS_LATER.test(text)) && [...DEFERRING_GLOBALS].some(obtainableGlobals(own, checker));

/** The smallest image a program can use, if any: by the names it has, and by whether it may print objects. */
function imageFor({ sourceFiles, checker }: MultiTypedAST): LibraryImageSource | undefined {
  const own = sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile);
  const names = spelledNames(own);
  if (NEED_MORE.some((name) => names.has(name))) return undefined;
  if (WEB_IMAGE.globals.some((name) => names.has(name))) return hidesTimers(own, checker) ? undefined : WEB_IMAGE;
  return mayPrintObjects(sourceFiles, checker) ? CONSOLE_IMAGE : undefined;
}

/**
 * (#9263) The compile of a program with a compiled image of libraries, where there is a library store and the program
 * may (#9828) need a class of the web platform or print objects. A program that needs more than that, by the names it uses
 * or as `fitsNone` says, is compiled as ever. (#9862) A program is on one without a store too if `libraryLink` asks for
 * that, and on none if it asks for the whole program. The result stays the object the compiler made: what is known about it
 * (`requiredPreparedUnsupportedCode`) hangs on that.
 */
export async function compileOnStoredImage(
  ast: MultiTypedAST,
  fitsNone: boolean,
  libraryLink: LibraryLink | undefined,
  compileWith: (libraryImages: readonly LibraryImage[]) => Promise<CompileResult>,
): Promise<{ readonly result: CompileResult; readonly warnings: CompileError[] }> {
  const warnings: CompileError[] = [];
  const source = fitsNone || libraryLink === "whole-program" ? undefined : imageFor(ast);
  if (!source) return { result: await compileWith([]), warnings };
  if (libraryLink) ensureLibraryStore();
  const library = await compiledLibrary(source.text).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `A compiled library cannot be made, so this build takes longer (${reason}).`;
    warnings.push({ message, line: 1, column: 1, severity: "warning", file: ast.entryFile.fileName });
    return undefined;
  });
  return { result: await compileWith(library ? [{ source, load: () => library }] : []), warnings };
}
