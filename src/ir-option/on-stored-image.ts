// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { HOST_IMAGE, type LibraryImage } from "../compiler/library-image.js";
import type { CompileError, CompileResult } from "../index.js";
import { compiledLibrary } from "./compiled-library-store.js";

const IMAGE_GLOBALS = new RegExp(`\\b(?:${HOST_IMAGE.globals.join("|")})\\b`);

/**
 * (#9263) The compile of a program with the image of compiled libraries, where there is a library store and the program
 * may need one of them. The compile decides whether the program goes on it. Without the image it only takes longer.
 */
export async function compileOnStoredImage(
  { sourceFiles, checker, entryFile }: MultiTypedAST,
  compileWith: (libraryImages: readonly LibraryImage[]) => Promise<CompileResult>,
): Promise<CompileResult> {
  const own = sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile);
  if (!own.some(({ text }) => IMAGE_GLOBALS.test(text)) && !mayPrintObjects(sourceFiles, checker))
    return compileWith([]);
  const warnings: CompileError[] = [];
  const library = await compiledLibrary(HOST_IMAGE.text).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `The library image does not compile, so this build takes longer (${reason}).`;
    warnings.push({ message, line: 1, column: 1, severity: "warning", file: entryFile.fileName });
    return undefined;
  });
  const result = await compileWith(library ? [{ source: HOST_IMAGE, load: () => library }] : []);
  return { ...result, errors: [...warnings, ...result.errors] };
}
