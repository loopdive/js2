// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) The build of a program whose packages are linked: its parts (`cut-program.ts`) are compiled one by one on the
// same compiled library, and a part that the store has is not compiled again.

import type { MultiTypedAST } from "../checker/index.js";
import { type LibraryImageContent, type LibraryImageSource, neededSlots } from "../compiler/library-image.js";
import { linkParts } from "../compiler/linked-parts.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import { librarySupply } from "../compiler/realm-library-supply.js";
import { readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import type { CompileError, CompileResult } from "../index.js";
import { globalsReplacedBy } from "../ir/realm/builtin-global-binding.js";
import { bytesDigest } from "../shared/contracts/text-digest.js";
import { compiledLibrary, type LibraryStore, libraryStore } from "./compiled-library-store.js";
import { cutProgram, PARTS_GLOBAL, type ProgramPart } from "./cut-program.js";
import { NotLinkable, type ProgramFiles } from "./module-graph.js";
import { imageFor, librariesOf, type OnImage, type QuickCompile, slowerBuild } from "./on-stored-image.js";

/** Has no code: the first part makes the global, and nowhere else does a program name it. */
const PARTS_ON_IMAGE = librarySupply("program-parts", "", [PARTS_GLOBAL]);

export interface LinkedCompile {
  readonly program: ProgramFiles;
  /** All beside the texts of a part that its compile depends on, as text. */
  readonly settings: (part: ProgramPart) => string;
  readonly compile: (onImage: OnImage, part: ProgramPart) => Promise<CompileResult>;
  /** The warnings of a part. */
  readonly warningsOf: (result: CompileResult) => readonly CompileError[];
  readonly compileWhole: () => Promise<QuickCompile>;
}

interface FinishedPart {
  readonly part: Uint8Array;
  readonly warnings: readonly CompileError[];
}

const RECORD_SECTION = "js2.finished-part";

const stored = ({ part, warnings }: FinishedPart): Uint8Array =>
  withCustomSection(
    part,
    RECORD_SECTION,
    new TextEncoder().encode(JSON.stringify({ digest: bytesDigest(part), warnings })),
  );

/** A damaged file is no answer. */
function restored(bytes: Uint8Array | undefined): FinishedPart | undefined {
  try {
    const section = bytes && readCustomSections(bytes, "a program part").find(({ name }) => name === RECORD_SECTION);
    if (!section) return undefined;
    const { digest, warnings } = JSON.parse(new TextDecoder().decode(section.payload));
    const part = bytes.slice(0, section.start);
    return digest === bytesDigest(part) ? { part, warnings } : undefined;
  } catch {
    return undefined;
  }
}

class PartCompiler {
  readonly #base: string;
  readonly #image: LibraryImageContent;

  constructor(
    readonly library: CompiledLibrary,
    source: LibraryImageContent,
    readonly store: LibraryStore,
    readonly replacedGlobals: readonly string[],
    readonly request: LinkedCompile,
  ) {
    this.#base = `${bytesDigest(library.module)} ${library.neededSlots} ${replacedGlobals}`;
    this.#image = {
      holds: [...source.holds, PARTS_ON_IMAGE.library.name],
      globals: [...source.globals, PARTS_GLOBAL],
    };
  }

  async compile(part: ProgramPart, place: { isFirst: boolean; isLast: boolean }): Promise<CompileResult> {
    const load = (): CompiledLibrary => ({
      ...this.library,
      part: { ...place, replacedGlobals: this.replacedGlobals },
    });
    const result = await this.request.compile(
      { realmLibraries: [PARTS_ON_IMAGE], libraryImages: [{ source: this.#image, load }], needsImage: true },
      part,
    );
    if (!result.success) throw new NotLinkable(result.errors[0]!.message);
    result.errors = result.errors.map(part.locate);
    return result;
  }

  /** A part before the last, from the store where that has it. */
  async early(part: ProgramPart, isFirst: boolean): Promise<FinishedPart> {
    const question = JSON.stringify([this.#base, isFirst, this.request.settings(part), part]);
    const known = restored(this.store.read(question));
    if (known) return known;
    const result = await this.compile(part, { isFirst, isLast: false });
    const finished = { part: result.programPart!, warnings: this.request.warningsOf(result) };
    this.store.write(question, stored(finished));
    return finished;
  }
}

async function link(
  source: LibraryImageSource,
  slots: number | undefined,
  ast: MultiTypedAST,
  request: LinkedCompile,
): Promise<QuickCompile> {
  const cut = cutProgram(request.program);
  const store = libraryStore();
  const compiled = await compiledLibrary(source).catch((error: unknown) => {
    throw new NotLinkable(`a compiled library cannot be made: ${error instanceof Error ? error.message : error}`);
  });
  const library = { ...compiled, neededSlots: slots };
  const own = ast.sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile);
  const compiler = new PartCompiler(library, source, store, globalsReplacedBy(ast.checker, own), request);
  const finished: FinishedPart[] = [];
  for (const part of cut.slice(0, -1)) finished.push(await compiler.early(part, finished.length === 0));
  // Its result says what the program exports and asks of its host, so it is not kept: it is what an edit changes most.
  const result = await compiler.compile(cut.at(-1)!, { isFirst: false, isLast: true });
  result.binary = linkParts(library, [...finished.map(({ part }) => part), result.programPart!]);
  result.programPart = undefined;
  return { result, warnings: [], partWarnings: finished.flatMap(({ warnings }) => warnings) };
}

/**
 * The program of `ast` with its packages linked, or compiled whole where it `fitsNone` of the compiled libraries or
 * cannot be cut.
 */
export async function compileLinked(
  ast: MultiTypedAST,
  fitsNone: boolean,
  request: LinkedCompile,
): Promise<QuickCompile> {
  try {
    const libraries = fitsNone ? [] : librariesOf(ast);
    const source = fitsNone ? undefined : imageFor(ast, libraries);
    if (!source) throw new NotLinkable("it needs what no compiled library has");
    return await link(source, neededSlots(ast, libraries), ast, request);
  } catch (error) {
    if (!(error instanceof NotLinkable)) throw error;
    const { result, warnings } = await request.compileWhole();
    const reason = `The packages are compiled with the program (${error.message}).`;
    return { result, warnings: result.success ? [...warnings, ...slowerBuild(ast, reason)] : warnings };
  }
}
