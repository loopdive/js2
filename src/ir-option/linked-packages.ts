// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) The build of a program whose packages are linked: its parts (`cut-program.ts`) are compiled on the same
// compiled library, (#10212) several at the same time where there are threads. A part that the store has is not compiled again.

import type { MultiTypedAST } from "../checker/index.js";
import { type LibraryImageSource, neededSlots } from "../compiler/library-image.js";
import { linkParts } from "../compiler/linked-parts.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import { namesBuiltinsAtRunTime } from "../compiler/run-time-names.js";
import { readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import type { CompileError, CompileResult } from "../index.js";
import { globalsReplacedBy } from "../ir/realm/builtin-global-binding.js";
import { bytesDigest } from "../shared/contracts/text-digest.js";
import type { Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { compiledLibrary, type LibraryStore, libraryStore } from "./compiled-library-store.js";
import { cutProgram, type ProgramPart } from "./cut-program.js";
import { type FileOrigins, userPlace } from "./edited-text.js";
import { NotLinkable, type ProgramFiles } from "./module-graph.js";
import { imageWith, librariesOf, type QuickCompile, slowerBuild } from "./on-stored-image.js";
import {
  answerOf,
  compilePart,
  type PartJob,
  type PartThreads,
  partThreads,
  type ThreadAnswer,
} from "./part-compile.js";

export interface LinkedCompile {
  readonly program: ProgramFiles;
  /** (#10172) Its parts are lowered together with the last one, not joined when they are finished. */
  readonly inLinearMemory: boolean;
  /** All beside the texts of a part that its compile depends on, as text. */
  readonly settings: (part: ProgramPart) => string;
  readonly options: (part: ProgramFiles) => Test262CompileOptions;
  readonly forms: PartJob["forms"];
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

type PartPlace = Omit<NonNullable<CompiledLibrary["part"]>, "replacedGlobals">;

function linkable<Result extends Pick<CompileResult, "success" | "errors">>(result: Result): Result {
  if (!result.success) throw new NotLinkable(result.errors[0]!.message);
  return result;
}

class PartCompiler {
  readonly #base: string;

  constructor(
    readonly library: CompiledLibrary,
    readonly source: PartJob["source"],
    readonly store: LibraryStore,
    readonly replacedGlobals: readonly string[],
    /** The files that pieces of large ones come from. */
    readonly pieces: FileOrigins,
    readonly request: LinkedCompile,
  ) {
    this.#base = `${bytesDigest(library.module)} ${library.neededSlots} ${replacedGlobals}`;
  }

  #job(part: ProgramFiles, place: PartPlace): PartJob {
    const { neededSlots, onlyReached } = this.library;
    return {
      part,
      options: this.request.options(part),
      source: this.source,
      library: { neededSlots, onlyReached, part: { ...place, replacedGlobals: this.replacedGlobals } },
      forms: [this.pieces, ...this.request.forms],
    };
  }

  /** The unsupported code names the user's places already. */
  warningsOf(answer: ThreadAnswer): readonly CompileError[] {
    const errors = answer.errors.map((row) => userPlace([this.pieces], row));
    return this.request.warningsOf({ ...answer, errors });
  }

  async last(part: ProgramFiles, earlier?: readonly Uint8Array[]): Promise<CompileResult> {
    return linkable(await compilePart(this.#job(part, { isFirst: false, isLast: true, earlier }), this.library));
  }

  /**
   * A part before the last, from the store where that has it. The compile begins at once where a thread does it, and
   * else when the answer is called for.
   */
  early(part: ProgramPart, isFirst: boolean, threads: PartThreads | undefined): () => Promise<FinishedPart> {
    const question = JSON.stringify([this.#base, isFirst, this.request.settings(part), part]);
    const known = restored(this.store.read(question));
    if (known) return async () => known;
    const job = this.#job(part, { isFirst, isLast: false });
    // What joins the sources of Python files is code, which cannot go to a thread.
    const begun = job.options.joinSources ? undefined : threads?.compile(job);
    return async () => {
      const result = linkable((await begun) ?? answerOf(await compilePart(job, this.library)));
      const finished = { part: result.programPart!, warnings: this.warningsOf(result) };
      this.store.write(question, stored(finished));
      return finished;
    };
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
  const { parts, origins } = cutProgram(program);
  const store = libraryStore();
  const partSource = { ...source, besideLinear: inLinearMemory };
  const compiled = await compiledLibrary(partSource).catch((error: unknown) => {
    throw new NotLinkable(`a compiled library cannot be made: ${error instanceof Error ? error.message : error}`);
  });
  // A finished part says itself what it reaches. Of neutral ones only the last build asks, for all of them.
  const library = { ...compiled, neededSlots: slots, ...(inLinearMemory && { onlyReached }) };
  const compiler = new PartCompiler(library, partSource, store, replacedGlobals, origins, request);
  const last = parts.at(-1)!;
  const threads = partThreads(partSource, last);
  try {
    const answers = parts.slice(0, -1).map((part, index) => compiler.early(part, index === 0, threads));
    // Its result says what the program exports and asks of its host, so it is not kept: it is what an edit changes most.
    let result: CompileResult | undefined;
    if (threads && !inLinearMemory) {
      await threads.begun();
      result = await compiler.last(last);
    }
    const finished: FinishedPart[] = [];
    for (const answer of answers) finished.push(await answer());
    const earlier = finished.map(({ part }) => part);
    result ??= await compiler.last(last, inLinearMemory ? earlier : undefined);
    const binary = inLinearMemory ? result.binary : linkParts(library, [...earlier, result.programPart!]);
    const warnings = [...finished.flatMap(({ warnings }) => warnings), ...compiler.warningsOf(answerOf(result))];
    return { result, warnings: [], linked: { binary, warnings } };
  } finally {
    threads?.stop();
  }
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
