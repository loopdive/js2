// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { LIBRARY_GLOBALS } from "../compiler/global-libraries.js";
import { CONSOLE_IMAGE, type LibraryImage, type LibraryImageSource, WEB_IMAGE } from "../compiler/library-image.js";
import type { CompileError, CompileResult } from "../index.js";
import { compiledLibrary } from "./compiled-library-store.js";

const anyOf = (names: readonly string[]): RegExp => new RegExp(`\\b(?:${names.join("|")})\\b`);
const NAMES_WEB_IMAGE = anyOf(WEB_IMAGE.globals);
/** What needs a library that no image holds. */
const NEEDS_MORE = anyOf([...LIBRARY_GLOBALS].filter((name) => !WEB_IMAGE.globals.includes(name)));

/** The smallest image a program can use, if any: by the names in its text, and by whether it may print objects. */
function imageFor({ sourceFiles, checker }: MultiTypedAST): LibraryImageSource | undefined {
  const own = sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile);
  if (own.some(({ text }) => NEEDS_MORE.test(text))) return undefined;
  if (own.some(({ text }) => NAMES_WEB_IMAGE.test(text))) return WEB_IMAGE;
  return mayPrintObjects(sourceFiles, checker) ? CONSOLE_IMAGE : undefined;
}

/**
 * (#9263) The compile of a program with a compiled image of libraries, where there is a library store and the program
 * may (#9828) need a class of the web platform or print objects. A program that needs more than that, by the names it uses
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
