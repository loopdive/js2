// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { LIBRARY_GLOBALS } from "../compiler/global-libraries.js";
import { CONSOLE_IMAGE, type LibraryImage } from "../compiler/library-image.js";
import type { CompileError, CompileResult } from "../index.js";
import { compiledLibrary } from "./compiled-library-store.js";

/** What may ask the host for the time, or needs a library that the image lacks. */
const NEEDS_MORE = new RegExp(`\\b(?:Date|Atomics|${[...LIBRARY_GLOBALS].join("|")})\\b`);

/**
 * (#9263) The compile of a program with the compiled console library, where there is a library store and the program may
 * print objects. A module on a library is finished, so nothing connects it to its host: a program that may need one, by
 * the names it uses or as `fitsNone` says, is compiled as ever. The result stays the object the compiler made: what is known
 * about it (`requiredPreparedUnsupportedCode`) hangs on that.
 */
export async function compileOnStoredImage(
  { sourceFiles, checker, entryFile }: MultiTypedAST,
  fitsNone: boolean,
  compileWith: (libraryImages: readonly LibraryImage[]) => Promise<CompileResult>,
): Promise<{ readonly result: CompileResult; readonly warnings: readonly CompileError[] }> {
  const warnings: CompileError[] = [];
  const own = sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile);
  if (fitsNone || own.some(({ text }) => NEEDS_MORE.test(text)) || !mayPrintObjects(sourceFiles, checker))
    return { result: await compileWith([]), warnings };
  const library = await compiledLibrary(CONSOLE_IMAGE.text).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `The console library does not compile, so this build takes longer (${reason}).`;
    warnings.push({ message, line: 1, column: 1, severity: "warning", file: entryFile.fileName });
    return undefined;
  });
  return { result: await compileWith(library ? [{ source: CONSOLE_IMAGE, load: () => library }] : []), warnings };
}
