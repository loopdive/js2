// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { holdsNodeLibrary } from "../compiler/console-library.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { DEFERRING_GLOBALS, RUNS_LATER } from "../compiler/global-libraries.js";
import { intlLibrary } from "../compiler/intl-library.js";
import { CONSOLE_IMAGE, INTL_IMAGE, type LibraryImageSource, WEB_IMAGE } from "../compiler/library-image.js";
import { LibraryBodies } from "../compiler/library-bodies.js";
import type { StoredLibrary } from "../backend/linear/kept-library.js";
import { givenPlaces, type LinkerLibrary } from "../compiler/linker-library.js";
import { filesOnImage, NODE_IMAGE, NODE_LIBRARY, NODE_ON_IMAGE } from "../compiler/node-image.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import { obtainableGlobals } from "../compiler/run-time-names.js";
import { demandedLibraries, type SourceSupply } from "../compiler/realm-library-supply.js";
import type { CompileError, CompileResult } from "../index.js";
import type { ProgramFiles } from "../node-library/module-files.js";
import { suppliesOf, type Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { ts } from "../ts-api.js";
import {
  compiledLibrary,
  hasLibraryStore,
  keepLinkedModule,
  type LibrarySource,
  linkedModule,
  storedLibrary,
} from "./compiled-library-store.js";
import { ownSources } from "./javascript-program.js";
import type { LibraryLink, NativeLibraryModule } from "../shared/contracts/library-link.js";

/**
 * Whether a program can obtain a timer without a name that tells: the host could not resume it (`mayRunLater`). Only on
 * the image is there a timer that the program does not name.
 */
const hidesTimers = (own: readonly ts.SourceFile[], checker: ts.TypeChecker): boolean =>
  !own.some(({ text }) => RUNS_LATER.test(text)) && [...DEFERRING_GLOBALS].some(obtainableGlobals(own, checker));

type ImageSource = LibraryImageSource & LibrarySource;

/** Node's image is stored by name. Both choices outlive the checker that selected them. */
type ImageChoice = ImageSource | typeof NODE_LIBRARY;

/** The libraries that the program needs beside its own files. */
export const librariesOf = (ast: MultiTypedAST): readonly SourceSupply[] =>
  demandedLibraries(suppliesOf({}, intlLibrary(ast, []), false), ast, !ts.isExternalModule(ast.entryFile), []).sources;

/** The smallest image that holds the `libraries` a program needs, if any. */
export function imageWith(ast: MultiTypedAST, libraries: readonly SourceSupply[]): LibraryImageSource | undefined {
  if (libraries.length === 0) return CONSOLE_IMAGE;
  if (hidesTimers(ownSources(ast), ast.checker)) return undefined;
  return [WEB_IMAGE, INTL_IMAGE].find(({ holds }) => libraries.every(({ library }) => holds.includes(library.name)));
}

/** The image for a program that is compiled in one piece, or for one that the linker adds the library to. */
export function imageFor(
  ast: MultiTypedAST,
  libraryLink: LibraryLink | undefined,
  linksLibrary = false,
): ImageChoice | undefined {
  // (#9862) Who asks for a link gets it without a store too.
  if (libraryLink ? libraryLink === "whole-program" : !hasLibraryStore()) return undefined;
  // What wakes a program is exported by its entry, which makes a module of a script.
  if (holdsNodeLibrary(ast)) return ts.isExternalModule(ast.entryFile) && !linksLibrary ? NODE_LIBRARY : undefined;
  const image = imageWith(ast, librariesOf(ast));
  // The console's library alone pays only for a program that may print objects.
  if (!image || (image === CONSOLE_IMAGE && !mayPrintObjects(ast.sourceFiles, ast.checker))) return undefined;
  if (!linksLibrary) return image;
  // One library for nearly all commands: what a program does not reach is left out.
  return { ...(image === CONSOLE_IMAGE ? WEB_IMAGE : image), isForCommands: true, besideLinear: true };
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
  readonly linked?: LinkedParts;
  readonly nativeLibrary?: NativeLibraryModule;
}

/** (#10129) A program made of parts. The result is that of the last one, unchanged, because a changed one has no reports. */
export interface LinkedParts {
  readonly binary: Uint8Array;
  /** What the compiles of all parts warned of, at the places in the user's files. */
  readonly warnings: readonly CompileError[];
}
type CompileWith = (onImage: OnImage) => Promise<CompileResult>;

export const slowerBuild = (file: string, message: string): CompileError[] => [
  { message, line: 1, column: 1, severity: "warning", file },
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
async function compileOnNode(file: string, compileWith: CompileWith): Promise<QuickCompile> {
  const library = storedLibrary(NODE_LIBRARY);
  if (!library) return { result: await compileWith({}), warnings: [] };
  const quick = await compileWith(onNode(library, { files: filesOnImage(), waits: true }));
  if (quick.success) return { result: quick, warnings: [] };
  const result = await compileWith({});
  // What the program's own fault is, that compile says too.
  return { result, warnings: result.success ? slowerBuild(file, quick.errors[0]!.message) : [] };
}

/**
 * (#10862) The program whose module every other one is linked with. It is none of the user's, whose functions would
 * otherwise come from there, where clang cannot optimize them with their callers.
 */
const FIRST_PROGRAM = "console.log({});";

/** (#10767) The compile of a program that the linker adds the library to, or of a whole one where that cannot be. */
async function compileForLinker(
  source: ImageSource,
  library: CompiledLibrary & { readonly bodies: LibraryBodies },
  entry: string,
  compileWith: CompileWith,
): Promise<Pick<QuickCompile, "result" | "nativeLibrary">> {
  const compileOnto = async (stored?: StoredLibrary, files?: OnImage["files"]) => {
    const linker: LinkerLibrary = { stored };
    const bodies = new LibraryBodies(library.bodies.text, linker);
    const result = await compileWith({ files, libraryImages: [{ source, load: () => ({ ...library, bodies }) }] });
    return { result, serves: linker.serves };
  };
  let linked = linkedModule(source);
  if (!linked) {
    const { result, serves } = await compileOnto(undefined, { [entry]: FIRST_PROGRAM });
    if (!result.success || !serves) return { result: await compileWith({}) };
    linked = { module: result.binary, stored: serves };
    keepLinkedModule(source, linked);
  }
  const { module, stored } = linked;
  const { result, serves } = await compileOnto(stored);
  if (!result.success || serves === undefined) return { result };
  if (serves === false) return { result: await compileWith({}) };
  return { result, nativeLibrary: { module, given: givenPlaces(stored) } };
}

/** On the image of `source`, whose library this build makes where the store lacks it. */
async function compileOn(
  source: ImageSource,
  file: string,
  entry: string,
  compileWith: CompileWith,
): Promise<QuickCompile> {
  let warnings: CompileError[] = [];
  const library = await compiledLibrary(source).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    warnings = slowerBuild(file, `A compiled library cannot be made, so this build takes longer (${reason}).`);
    return undefined;
  });
  const bodies = source.isForCommands && library?.bodies;
  if (bodies) return { ...(await compileForLinker(source, { ...library, bodies }, entry, compileWith)), warnings };
  const libraryImages = library && [{ source, load: () => library }];
  return { result: await compileWith({ libraryImages }), warnings };
}

/**
 * (#9263) The compile of a program with a compiled image of libraries, where there is a library store and the program
 * may print objects, need (#9828) a class of the web platform, (#9858) `Intl` or `Temporal`, or (#9294) import a module of
 * Node. A program that needs more than that is compiled as ever. The result stays the object the compiler made: what is
 * known about it (`requiredPreparedUnsupportedCode`) hangs on that.
 */
export async function compileOnStoredImage(
  file: string,
  entry: string,
  image: ImageChoice | undefined,
  compileWith: CompileWith,
): Promise<QuickCompile> {
  if (image === NODE_LIBRARY) return compileOnNode(file, compileWith);
  if (image) return compileOn(image, file, entry, compileWith);
  return { result: await compileWith({}), warnings: [] };
}
