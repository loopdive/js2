// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) The build of a program whose packages are linked: its parts (`cut-program.ts`) are compiled one by one on the
// same compiled library, and a part that the store has is not compiled again.

import type { MultiTypedAST } from "../checker/index.js";
import { type LibraryImageContent, type LibraryImageSource, neededSlots } from "../compiler/library-image.js";
import { linkParts } from "../compiler/linked-parts.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import { namesBuiltinsAtRunTime } from "../compiler/run-time-names.js";
import { librarySupply } from "../compiler/realm-library-supply.js";
import { readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import type { CompileError, CompileResult } from "../index.js";
import { globalsReplacedBy } from "../ir/realm/builtin-global-binding.js";
import { bytesDigest } from "../shared/contracts/text-digest.js";
import { compiledLibrary, type LibraryStore, libraryStore } from "./compiled-library-store.js";
import { cutProgram, PARTS_GLOBAL } from "./cut-program.js";
import { NotLinkable, type ProgramFiles } from "./module-graph.js";
import { imageWith, librariesOf, type OnImage, type QuickCompile, slowerBuild } from "./on-stored-image.js";

/** Has no code: the first part makes the global, and nowhere else does a program name it. */
const PARTS_ON_IMAGE = librarySupply("program-parts", "", [PARTS_GLOBAL]);

export interface LinkedCompile {
  readonly program: ProgramFiles;
  /** (#10172) Its parts are lowered together with the last one, not joined when they are finished. */
  readonly inLinearMemory: boolean;
  /** All beside the texts of a part that its compile depends on, as text. */
  readonly settings: (part: ProgramFiles) => string;
  readonly compile: (onImage: OnImage, part: ProgramFiles) => Promise<CompileResult>;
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

type PartPlace = NonNullable<CompiledLibrary["part"]>;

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

  async compile(part: ProgramFiles, place: Omit<PartPlace, "replacedGlobals">): Promise<CompileResult> {
    const load = (): CompiledLibrary => ({
      ...this.library,
      part: { ...place, replacedGlobals: this.replacedGlobals },
    });
    const result = await this.request.compile(
      { realmLibraries: [PARTS_ON_IMAGE], libraryImages: [{ source: this.#image, load }], needsImage: true },
      part,
    );
    if (!result.success) throw new NotLinkable(result.errors[0]!.message);
    return result;
  }

  /** A part before the last, from the store where that has it. */
  async early(part: ProgramFiles, isFirst: boolean): Promise<FinishedPart> {
    const question = JSON.stringify([this.#base, isFirst, this.request.settings(part), part]);
    const known = restored(this.store.read(question));
    if (known) return known;
    const result = await this.compile(part, { isFirst, isLast: false });
    const finished = { part: result.programPart!, warnings: this.request.warningsOf(result) };
    this.store.write(question, stored(finished));
    return finished;
  }
}

/** What the parts of a program are compiled on. It outlives the checker that chose it. */
export interface PartsBase {
  readonly source: LibraryImageSource;
  readonly slots: number | undefined;
  /** Whether the program names no built-in at run time, so that a library function it does not reach can go. */
  readonly onlyReached: boolean;
  readonly replacedGlobals: readonly string[];
}

/** The base for the program of `ast`, if a compiled library has all it needs. */
export function partsBaseFor(ast: MultiTypedAST): PartsBase | undefined {
  const { sourceFiles, checker } = ast;
  const libraries = librariesOf(ast);
  const source = imageWith(ast, libraries);
  return (
    source && {
      source,
      slots: neededSlots(ast, libraries),
      onlyReached: !namesBuiltinsAtRunTime(sourceFiles, checker),
      replacedGlobals: globalsReplacedBy(
        checker,
        sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile),
      ),
    }
  );
}

async function link(base: PartsBase, request: LinkedCompile): Promise<QuickCompile> {
  const { source, slots, onlyReached, replacedGlobals } = base;
  const { program, inLinearMemory } = request;
  const cut = cutProgram(program);
  const store = libraryStore();
  const compiled = await compiledLibrary({ ...source, besideLinear: inLinearMemory }).catch((error: unknown) => {
    throw new NotLinkable(`a compiled library cannot be made: ${error instanceof Error ? error.message : error}`);
  });
  // A finished part says itself what it reaches. Of neutral ones only the last build asks, for all of them.
  const library = { ...compiled, neededSlots: slots, ...(inLinearMemory && { onlyReached }) };
  const compiler = new PartCompiler(library, source, store, replacedGlobals, request);
  const finished: FinishedPart[] = [];
  for (const part of cut.slice(0, -1)) finished.push(await compiler.early(part, finished.length === 0));
  // Its result says what the program exports and asks of its host, so it is not kept: it is what an edit changes most.
  const parts = finished.map(({ part }) => part);
  const last = { isFirst: false, isLast: true, earlier: inLinearMemory ? parts : undefined };
  const result = await compiler.compile(cut.at(-1)!, last);
  if (!inLinearMemory) result.binary = linkParts(library, [...parts, result.programPart!]);
  result.programPart = undefined;
  return { result, warnings: [], partWarnings: finished.flatMap(({ warnings }) => warnings) };
}

/**
 * The program with its packages linked, or compiled whole where it has no `base` or cannot be cut. A warning about that
 * is at the start of `file`.
 */
export async function compileLinked(
  file: string,
  base: PartsBase | undefined,
  request: LinkedCompile,
): Promise<QuickCompile> {
  try {
    if (!base) throw new NotLinkable("it needs what no compiled library has");
    return await link(base, request);
  } catch (error) {
    if (!(error instanceof NotLinkable)) throw error;
    const { result, warnings } = await request.compileWhole();
    const reason = `The packages are compiled with the program (${error.message}).`;
    return { result, warnings: result.success ? [...warnings, ...slowerBuild(file, reason)] : warnings };
  }
}
