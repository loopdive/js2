// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10212) The compile of one part of a linked program, and threads for it. What a part needs is data, so a thread that
 * has the compiler can do it: the parts before the last ask nothing of each other.
 */
import type { LibraryImageSource } from "../compiler/library-image.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import { librarySupply } from "../compiler/realm-library-supply.js";
import type { CompileResult } from "../index.js";
import type { LocatePlace } from "../ir/control-flow/unsupported-throws.js";
import { compileMulti, type Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { compiledLibrary, type LibrarySource } from "./compiled-library-store.js";
import { PARTS_GLOBAL } from "./cut-program.js";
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
}

/** Compiles the part of `job`, on `compiled`, the library that the job names. */
export function compilePart(
  { part, options, source, library }: PartJob,
  compiled: CompiledLibrary,
  located: LocatePlace,
): Promise<CompileResult> {
  const image = {
    holds: [...source.holds, PARTS_ON_IMAGE.library.name],
    globals: [...source.globals, PARTS_GLOBAL],
  };
  const load = (): CompiledLibrary => ({ ...compiled, ...library });
  return compileMulti(
    part.files,
    part.entry,
    { ...options, realmLibraries: [PARTS_ON_IMAGE], libraryImages: [{ source: image, load }], needsImage: true },
    located,
  );
}

/** What a thread answers, as data. */
export type ThreadAnswer = Pick<CompileResult, "success" | "errors" | "programPart">;

/**
 * Compiles the part of `job` in a thread, on the library that its store has. Undefined for a part with code that js2
 * does not support: the error it throws names a place in the user's text, which only the thread with that text knows.
 */
export async function answerJob(job: PartJob): Promise<ThreadAnswer | undefined> {
  let asksPlace = false;
  const located = (): never => {
    asksPlace = true;
    throw new Error("the place is not known in this thread");
  };
  try {
    const { success, errors, programPart } = await compilePart(job, await compiledLibrary(job.source), located);
    return asksPlace ? undefined : { success, errors, programPart };
  } catch (error) {
    if (asksPlace) return undefined;
    throw error;
  }
}

/** Threads for the parts of one program. */
export interface PartThreads {
  /** Undefined where the thread that asks has to compile the part itself. */
  compile(job: PartJob): Promise<ThreadAnswer | undefined>;
  /** Done when no job waits for a thread any more. From then on, the thread that asks can have work of its own. */
  begun(): Promise<void>;
  stop(): void;
}

let openThreads: (() => PartThreads) | undefined;

/** For all compiles of this process. Without it, one part is compiled after the other. */
export function usePartThreads(open: typeof openThreads): void {
  openThreads = open;
}

export const partThreads = (): PartThreads | undefined => openThreads?.();
