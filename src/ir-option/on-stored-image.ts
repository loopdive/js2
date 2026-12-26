// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { holdsNodeLibrary } from "../compiler/console-library.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { LIBRARY_GLOBALS } from "../compiler/global-libraries.js";
import { CONSOLE_IMAGE } from "../compiler/library-image.js";
import { FILES_ON_IMAGE, NODE_IMAGE, NODE_LIBRARY, NODE_ON_IMAGE } from "../compiler/node-image.js";
import type { CompileError, CompileResult } from "../index.js";
import type { Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { ts } from "../ts-api.js";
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

interface QuickCompile {
  readonly result: CompileResult;
  readonly warnings: readonly CompileError[];
}
type CompileWith = (onImage: OnImage) => Promise<CompileResult>;

const slowerBuild = ({ entryFile }: MultiTypedAST, message: string): CompileError[] => [
  { message, line: 1, column: 1, severity: "warning", file: entryFile.fileName },
];

/** (#9294) On Node's library, where the store has it: to compile that takes minutes and more memory than a process has. */
async function compileOnNode(ast: MultiTypedAST, compileWith: CompileWith): Promise<QuickCompile> {
  // What wakes a program is exported by its entry, which makes a module of a script.
  const library = ts.isExternalModule(ast.entryFile) ? storedLibrary(NODE_LIBRARY) : undefined;
  if (!library) return { result: await compileWith({}), warnings: [] };
  const quick = await compileWith({
    files: FILES_ON_IMAGE,
    waits: true,
    realmLibraries: [NODE_ON_IMAGE],
    libraryImages: [{ source: NODE_IMAGE, load: () => library }],
    needsImage: true,
  });
  if (quick.success) return { result: quick, warnings: [] };
  const result = await compileWith({});
  // What the program's own fault is, that compile says too.
  return { result, warnings: result.success ? slowerBuild(ast, quick.errors[0]!.message) : [] };
}

async function compileOnConsole(ast: MultiTypedAST, compileWith: CompileWith): Promise<QuickCompile> {
  let warnings: CompileError[] = [];
  const library = await compiledLibrary(CONSOLE_IMAGE.text).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    warnings = slowerBuild(ast, `The console library does not compile, so this build takes longer (${reason}).`);
    return undefined;
  });
  const libraryImages = library && [{ source: CONSOLE_IMAGE, load: () => library }];
  return { result: await compileWith({ libraryImages }), warnings };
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
  compileWith: CompileWith,
): Promise<QuickCompile> {
  if (!fitsNone && hasLibraryStore()) {
    if (holdsNodeLibrary(ast)) return compileOnNode(ast, compileWith);
    if (!ownSources(ast).some(({ text }) => NEEDS_MORE.test(text)) && mayPrintObjects(ast.sourceFiles, ast.checker))
      return compileOnConsole(ast, compileWith);
  }
  return { result: await compileWith({}), warnings: [] };
}
