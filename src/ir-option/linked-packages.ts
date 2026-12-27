// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) The build of a program whose packages are linked: its parts (`cut-program.ts`) are compiled one by one on the
// same compiled library, and a part that the store has is not compiled again.

import type { MultiTypedAST } from "../checker/index.js";
import { type LibraryImageSource, neededSlots } from "../compiler/library-image.js";
import { linkParts } from "../compiler/linked-parts.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import { readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import type { CompileError, CompileResult } from "../index.js";
import type { LocatePlace } from "../ir/control-flow/unsupported-throws.js";
import { globalsReplacedBy } from "../ir/realm/builtin-global-binding.js";
import { bytesDigest } from "../shared/contracts/text-digest.js";
import type { Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { compiledLibrary, type LibraryStore, libraryStore } from "./compiled-library-store.js";
import { cutProgram } from "./cut-program.js";
import { NotLinkable, type ProgramFiles } from "./module-graph.js";
import { imageFor, librariesOf, type QuickCompile, slowerBuild } from "./on-stored-image.js";
import { compilePart, type PartJob, type PartThreads, partThreads, type ThreadAnswer } from "./part-compile.js";

export interface LinkedCompile {
  readonly program: ProgramFiles;
  /** All beside the texts of a part that its compile depends on, as text. */
  readonly settings: (part: ProgramFiles) => string;
  readonly options: (part: ProgramFiles) => Test262CompileOptions;
  readonly located: LocatePlace;
  /** The warnings of a part. */
  readonly warningsOf: (result: ThreadAnswer) => readonly CompileError[];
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

  constructor(
    readonly library: CompiledLibrary,
    readonly source: LibraryImageSource,
    readonly store: LibraryStore,
    readonly replacedGlobals: readonly string[],
    readonly request: LinkedCompile,
  ) {
    this.#base = `${bytesDigest(library.module)} ${library.neededSlots} ${replacedGlobals}`;
  }

  #job(part: ProgramFiles, place: { isFirst: boolean; isLast: boolean }): PartJob {
    // The report on slow code is that of the last part.
    const options = { ...this.request.options(part), ...(!place.isLast && { performanceReport: false }) };
    return {
      part,
      options,
      source: this.source,
      library: {
        neededSlots: this.library.neededSlots,
        part: { ...place, replacedGlobals: this.replacedGlobals },
      },
    };
  }

  async #compile(job: PartJob): Promise<CompileResult> {
    return linkable(await compilePart(job, this.library, this.request.located));
  }

  last(part: ProgramFiles): Promise<CompileResult> {
    return this.#compile(this.#job(part, { isFirst: false, isLast: true }));
  }

  /**
   * A part before the last, from the store where that has it. The compile begins at once where a thread does it, and
   * else when the answer is called for.
   */
  early(part: ProgramFiles, isFirst: boolean, threads: PartThreads | undefined): () => Promise<FinishedPart> {
    const question = JSON.stringify([this.#base, isFirst, this.request.settings(part), part]);
    const known = restored(this.store.read(question));
    if (known) return async () => known;
    const job = this.#job(part, { isFirst, isLast: false });
    const begun = threads?.compile(job);
    return async () => {
      const answer = await begun;
      const result = answer ? linkable(answer) : await this.#compile(job);
      const finished = { part: result.programPart!, warnings: this.request.warningsOf(result) };
      this.store.write(question, stored(finished));
      return finished;
    };
  }
}

function linkable<Result extends ThreadAnswer>(result: Result): Result {
  if (!result.success) throw new NotLinkable(result.errors[0]!.message);
  return result;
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
  const threads = partThreads();
  try {
    const answers = cut.slice(0, -1).map((part, index) => compiler.early(part, index === 0, threads));
    await threads?.begun();
    // Its result says what the program exports and asks of its host, so it is not kept: it is what an edit changes most.
    const result = await compiler.last(cut.at(-1)!);
    const finished: FinishedPart[] = [];
    for (const answer of answers) finished.push(await answer());
    result.binary = linkParts(library, [...finished.map(({ part }) => part), result.programPart!]);
    result.programPart = undefined;
    return { result, warnings: [], partWarnings: finished.flatMap(({ warnings }) => warnings) };
  } finally {
    threads?.stop();
  }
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
