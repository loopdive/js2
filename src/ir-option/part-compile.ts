// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10212) The compile of one part of a linked program, and threads for it. What a part needs is data, so a thread that
 * has the compiler can do it: the parts before the last ask nothing of each other.
 */
import type { LibraryImageSource } from "../compiler/library-image.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import { librarySupply } from "../compiler/realm-library-supply.js";
import type { CompileResult } from "../index.js";
import type { UnsupportedCode } from "../ir/control-flow/unsupported-throws.js";
import {
  compileMulti,
  requiredPreparedUnsupportedCode,
  type Test262CompileOptions,
} from "../test262/test262-prepared-entry.js";
import { compiledLibrary, libraryQuestion, type LibrarySource, libraryStore } from "./compiled-library-store.js";
import { PARTS_GLOBAL } from "./cut-program.js";
import { type FileOrigins, placeToThrow } from "./edited-text.js";
import type { ProgramFiles } from "./module-graph.js";

/** Has no code: the first part makes the global, and nowhere else does a program name it. */
const PARTS_ON_IMAGE = librarySupply("program-parts", "", [PARTS_GLOBAL]);

export interface PartJob {
  readonly part: ProgramFiles;
  /** Without what makes them a part's. */
  readonly options: Test262CompileOptions;
  /** The library that all parts are compiled on. */
  readonly source: LibraryImageSource & LibrarySource;
  readonly library: Pick<CompiledLibrary, "neededSlots" | "onlyReached" | "part">;
  /** The way from its files back to those of the user. */
  readonly forms: readonly FileOrigins[];
}

/** Compiles the part of `job`, on `compiled`, the library that the job names. */
export function compilePart(
  { part, options, source, library, forms }: PartJob,
  compiled: CompiledLibrary,
): Promise<CompileResult> {
  const image = {
    holds: [...source.holds, PARTS_ON_IMAGE.library.name],
    globals: [...source.globals, PARTS_GLOBAL],
    onlyAdds: false,
  };
  const load = (): CompiledLibrary => ({ ...compiled, ...library });
  return compileMulti(
    part.files,
    part.entry,
    { ...options, realmLibraries: [PARTS_ON_IMAGE], libraryImages: [{ source: image, load }], needsImage: true },
    placeToThrow(forms),
  );
}

/** What a compile answers, as data. */
export interface ThreadAnswer extends Pick<CompileResult, "success" | "errors" | "programPart"> {
  readonly unsupportedCode: readonly UnsupportedCode[];
}

/** A result keeps the unsupported code beside it, where only the thread that made it finds that. */
export const answerOf = (result: CompileResult): ThreadAnswer => ({
  success: result.success,
  errors: result.errors,
  programPart: result.programPart,
  unsupportedCode: requiredPreparedUnsupportedCode(result) ?? [],
});

/** Compiles the part of `job` in a thread, on the library that its store has. */
export const answerJob = async (job: PartJob): Promise<ThreadAnswer> =>
  answerOf(await compilePart(job, await compiledLibrary(job.source)));

/** Threads for the parts of one program. */
export interface PartThreads {
  /** Undefined where the thread that asks has to compile the part itself. */
  compile(job: PartJob): Promise<ThreadAnswer | undefined>;
  /** Done when no job waits for a thread any more. From then on, the thread that asks can have work of its own. */
  begun(): Promise<void>;
  stop(): void;
}

/** `meanwhile`: the part that the thread that asks compiles beside them. */
export type OpenPartThreads = (meanwhile: ProgramFiles) => PartThreads;

let openThreads: OpenPartThreads | undefined;

/** For all compiles of this process. Without it, one part is compiled after the other. */
export function usePartThreads(open: OpenPartThreads | undefined): void {
  openThreads = open;
}

/** None without the library of the parts in a store, because each thread would compile it. */
export const partThreads = (source: LibrarySource, meanwhile: ProgramFiles): PartThreads | undefined =>
  openThreads && libraryStore().read(libraryQuestion(source)) ? openThreads(meanwhile) : undefined;
