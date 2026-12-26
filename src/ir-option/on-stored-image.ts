// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { DEFERRING_GLOBALS, LIBRARY_GLOBALS, RUNS_LATER } from "../compiler/global-libraries.js";
import { INTL, methodsWithLocale } from "../compiler/intl-library.js";
import {
  CONSOLE_IMAGE,
  INTL_IMAGE,
  type LibraryImage,
  type LibraryImageSource,
  WEB_IMAGE,
} from "../compiler/library-image.js";
import { obtainableGlobals, spelledNames } from "../compiler/run-time-names.js";
import { TEMPORAL_LIBRARY } from "../compiler/temporal-library.js";
import type { CompileError, CompileResult } from "../index.js";
import type { ts } from "../ts-api.js";
import { compiledLibrary } from "./compiled-library-store.js";

/**
 * Whether a program can obtain a timer without a name that tells: the host could not resume it (`mayRunLater`). Only on
 * the image is there a timer that the program does not name.
 */
const hidesTimers = (own: readonly ts.SourceFile[], checker: ts.TypeChecker): boolean =>
  !own.some(({ text }) => RUNS_LATER.test(text)) && [...DEFERRING_GLOBALS].some(obtainableGlobals(own, checker));

/** The smallest image a program can use, if any: by the names it has, the methods it calls with a locale, and whether it may print objects. */
function imageFor({ sourceFiles, checker }: MultiTypedAST): LibraryImageSource | undefined {
  const own = sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile);
  const names = spelledNames(own);
  const needed = [...LIBRARY_GLOBALS].filter((name) => names.has(name));
  if (TEMPORAL_LIBRARY.library.members.some((name) => names.has(name)))
    needed.push(...TEMPORAL_LIBRARY.library.globals);
  if (methodsWithLocale(own).length > 0) needed.push(INTL);
  if (needed.length > 0) {
    if (hidesTimers(own, checker)) return undefined;
    return [WEB_IMAGE, INTL_IMAGE].find(({ globals }) => needed.every((name) => globals.includes(name)));
  }
  return mayPrintObjects(sourceFiles, checker) ? CONSOLE_IMAGE : undefined;
}

/**
 * (#9263) The compile of a program with a compiled image of libraries, where there is a library store and the program
 * may (#9828) need a class of the web platform, (#9858) `Intl` or `Temporal`, or print objects. A program that needs more than that, by the names it uses
 * or as `fitsNone` says, is compiled as ever. The result stays the object the compiler made: what is known about it
 * (`requiredPreparedUnsupportedCode`) hangs on that.
 */
export async function compileOnStoredImage(
  ast: MultiTypedAST,
  fitsNone: boolean,
  compileWith: (libraryImages: readonly LibraryImage[]) => Promise<CompileResult>,
): Promise<{ readonly result: CompileResult; readonly warnings: readonly CompileError[] }> {
  const warnings: CompileError[] = [];
  const source = fitsNone ? undefined : imageFor(ast);
  if (!source) return { result: await compileWith([]), warnings };
  const library = await compiledLibrary(source.text).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `A compiled library cannot be made, so this build takes longer (${reason}).`;
    warnings.push({ message, line: 1, column: 1, severity: "warning", file: ast.entryFile.fileName });
    return undefined;
  });
  return { result: await compileWith(library ? [{ source, load: () => library }] : []), warnings };
}
