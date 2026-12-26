// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { LIBRARY_GLOBALS } from "../compiler/global-libraries.js";
import { CONSOLE_IMAGE } from "../compiler/library-image.js";
import type { CompileError, CompileResult } from "../index.js";
import { LIBRARY_FILE } from "../shared/contracts/node-library-files.js";
import type { Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { compiledLibrary, hasLibraryStore, storedLibrary } from "./compiled-library-store.js";
import { ownSources } from "./javascript-program.js";

/** What needs a library that the image lacks. */
const NEEDS_MORE = new RegExp(`\\b(?:${[...LIBRARY_GLOBALS].join("|")})\\b`);

/** What the compile of a program on images has beside that of any other. */
export type OnImage = Pick<Test262CompileOptions, "libraryImages" | "realmLibraries" | "needsImage"> & {
  /** The files that stand in place of the program's own of the same names. */
  readonly files?: Readonly<Record<string, string>>;
  /** What is on the image may leave the host something to run later, also where the program's own text does not. */
  readonly waits?: boolean;
};

/**
 * (#9294) How a program that holds Node's library is on the image of it, or undefined where the store has none: to compile
 * that takes minutes and more memory than a process has, so a build does not begin it.
 */
async function onNodeImage(): Promise<OnImage | undefined> {
  const { FILES_ON_IMAGE, NODE_ON_IMAGE, nodeImage } = await import("../compiler/node-image.js");
  const source = nodeImage();
  const library = storedLibrary(source.text);
  return (
    library && {
      files: FILES_ON_IMAGE,
      waits: true,
      realmLibraries: [NODE_ON_IMAGE],
      libraryImages: [{ source, load: () => library }],
      needsImage: true,
    }
  );
}

/**
 * (#9263) The compile of a program with the compiled console library, where there is a library store and the program may
 * print objects, or (#9294) with Node's, where it imports a module of Node. A program that needs more than that, by the
 * names it uses or as `fitsNone` says, is compiled as ever. The result stays the object the compiler made: what is known
 * about it (`requiredPreparedUnsupportedCode`) hangs on that.
 */
export async function compileOnStoredImage(
  ast: MultiTypedAST,
  fitsNone: boolean,
  compileWith: (onImage: OnImage) => Promise<CompileResult>,
): Promise<{ readonly result: CompileResult; readonly warnings: readonly CompileError[] }> {
  const { sourceFiles, checker, entryFile } = ast;
  if (fitsNone || !hasLibraryStore()) return { result: await compileWith({}), warnings: [] };
  if (sourceFiles.some(({ fileName }) => fileName.endsWith(LIBRARY_FILE))) {
    const onImage = await onNodeImage();
    const quick = onImage && (await compileWith(onImage));
    if (quick?.success) return { result: quick, warnings: [] };
    const result = await compileWith({});
    // What the program's own fault is, that compile says too.
    return { result, warnings: quick && result.success ? [{ ...quick.errors[0]!, severity: "warning" }] : [] };
  }
  if (ownSources(ast).some(({ text }) => NEEDS_MORE.test(text)) || !mayPrintObjects(sourceFiles, checker))
    return { result: await compileWith({}), warnings: [] };
  const warnings: CompileError[] = [];
  const library = await compiledLibrary(CONSOLE_IMAGE.text).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `The console library does not compile, so this build takes longer (${reason}).`;
    warnings.push({ message, line: 1, column: 1, severity: "warning", file: entryFile.fileName });
    return undefined;
  });
  const libraryImages = library && [{ source: CONSOLE_IMAGE, load: () => library }];
  return { result: await compileWith({ libraryImages }), warnings };
}
