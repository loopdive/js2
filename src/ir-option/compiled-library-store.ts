// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9263) Libraries that are compiled once and kept, for development builds: a program on one skips compiling it, and
// carries the whole of it and of the runtime.

import type { LibraryImageSource } from "../compiler/library-image.js";
import { type CompiledLibrary, decodeLibrary } from "../compiler/program-library.js";
import { heldLibraries } from "../compiler/global-libraries.js";
import { compileRealmLibrary } from "../test262/compile-realm-library.js";
import { type OptimizeOptions, optimizeBinaryAsync } from "../optimize.js";
import type { LibraryModule } from "../shared/contracts/library-link.js";

/** Compiled libraries by the texts they come from, or a name (`NODE_LIBRARY`). A store may forget. */
export interface LibraryStore {
  read(question: string): Uint8Array | undefined;
  write(question: string, compiled: Uint8Array): void;
}

let store: LibraryStore | undefined;

/** Keeps the libraries of this process, for a caller who asks for one and set no store. */
function inMemory(): LibraryStore {
  const kept = new Map<string, Uint8Array>();
  return { read: (text) => kept.get(text), write: (text, compiled) => void kept.set(text, compiled) };
}

/** One store for all compiles of this process; without one, no program is put on a compiled library. */
export function useLibraryStore(next: LibraryStore | undefined): void {
  store = next;
}

/** From here on each library is kept, at least in memory. */
export function ensureLibraryStore(): void {
  store ??= inMemory();
}

/** (#9862) `library` as Binaryen makes it with `options`, once: every program that imports it gets the same file. */
export async function optimizedLibrary(
  { name, binary }: LibraryModule,
  options: OptimizeOptions,
): Promise<{ readonly library: LibraryModule; readonly warning?: string }> {
  const question = `${name} ${JSON.stringify(options)}`;
  const known = store?.read(question);
  if (known) return { library: { name, binary: known } };
  const result = await optimizeBinaryAsync(binary, options);
  if (result.optimized) store?.write(question, result.binary);
  return { library: { name, binary: result.binary }, warning: result.warning };
}

/** A damaged file is no answer, nor is a library that cannot ask the host for the time: the library is compiled again and written over it. */
function decoded(compiled: Uint8Array | undefined): CompiledLibrary | undefined {
  try {
    const library = compiled && decodeLibrary(compiled);
    return library?.host === "none" ? undefined : library;
  } catch {
    return undefined;
  }
}

/** What a library is compiled from. */
export type LibrarySource = Pick<LibraryImageSource, "text" | "holds">;

/** A library for programs that may ask their host for the time (#9595). */
export const compileForStore = ({ text, holds }: LibrarySource): Promise<Uint8Array> =>
  compileRealmLibrary(text, { hostServices: true, realmLibraries: heldLibraries(holds) });

/** (#10012) A library for WASI commands. */
export const compileForCommands = ({ text, holds }: LibrarySource): Promise<Uint8Array> =>
  compileRealmLibrary(text, { target: "wasi", realmLibraries: heldLibraries(holds) });

export const hasLibraryStore = (): boolean => store !== undefined;

/** The library that the store has for `question`. */
export const storedLibrary = (question: string): CompiledLibrary | undefined => decoded(store?.read(question));

/**
 * The library of `source`, compiled now unless the store has it; undefined without a store. A test brings its
 * own `compile`, because the whole runtime needs more memory than a test worker has.
 */
export async function compiledLibrary(
  source: LibrarySource,
  compile: (source: LibrarySource) => Promise<Uint8Array> = compileForStore,
): Promise<CompiledLibrary | undefined> {
  if (!store) return undefined;
  const known = storedLibrary(source.text);
  if (known) return known;
  const compiled = await compile(source);
  store.write(source.text, compiled);
  return decodeLibrary(compiled);
}
