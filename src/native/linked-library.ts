// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10767, #10862) Programs without the functions of the compiled library they are on. clang builds the functions of the
// library's module once, and each program is linked with these objects. What a program has in another form replaces theirs.

import { createHash } from "node:crypto";
import type { NativeLibraryModule } from "../shared/contracts/library-link.js";
import { commandSources, type Division, SHORT_BODY } from "./command-sources.js";
import type { LlvmFunction } from "./llvm-definitions.js";
import type { TranslatedModule } from "./module-to-llvm.js";
import { type NativeObjectStore, readObject, writeObject } from "./llvm-objects.js";
import { digest, type FunctionTexts } from "./shared-functions.js";
import type { LinkedCode } from "./throwing-functions.js";

/** What is kept of a library beside its objects. Functions are named by their places behind the imports. */
interface LibraryFacts {
  readonly texts: FunctionTexts;
  /** Of the functions that programs lack, those that an exception can leave. */
  readonly throwing: readonly number[];
  /** Of the same, the short ones. */
  readonly short: readonly (readonly [place: number, fn: LlvmFunction])[];
}

export interface LinkedLibrary extends LinkedCode {
  readonly module: Uint8Array;
  /** The LLVM files of the library alone. */
  sources(): Record<string, string>;
  /** Which functions of `program`, a program on the library, are defined there. */
  division(program: TranslatedModule): Division;
}

/** `copies`: whether the optimizer may copy short functions from one module to another. */
export function linkedLibrary(
  { module, given }: NativeLibraryModule,
  system: string,
  translate: (library: Uint8Array, linked: LinkedCode) => TranslatedModule,
  copies: boolean,
  objects?: NativeObjectStore,
): LinkedLibrary {
  const isGiven = new Set(given);
  let translated: TranslatedModule | undefined;
  // What a program has in its own form can throw, whatever the library's form does.
  const library = () => (translated ??= translate(module, { throws: (place) => !isGiven.has(place) }));
  const { texts, throwing, short } = libraryFacts(module, given, system, library, objects);
  const thrown = new Set(throwing);
  const shortOnes = new Map(copies ? short : []);
  return {
    module,
    throws: (place) => thrown.has(place),
    sources() {
      const { functions, imported, ...rest } = library();
      const strong = new Set(given.map((place) => functions[imported + place]!));
      return commandSources(
        { ...rest, functions, imported, commandStart: undefined, start: [] },
        {
          hasVariables: false,
          has: () => true,
          linkage: (fn) => (strong.has(fn) ? "hidden" : "weak hidden"),
          // A program may have a weak one in another form.
          copyOf: (fn) => (copies && strong.has(fn) ? fn : undefined),
        },
      );
    },
    division({ functions, imported }) {
      const places = new Map(given.map((place) => [functions[imported + place]!, place]));
      const isSame = new Set(functions.filter((fn) => !places.has(fn) && texts[fn.head] === digest(fn)));
      return {
        hasVariables: true,
        has: (fn) => !places.has(fn) && !isSame.has(fn),
        linkage: (fn) => (fn.head in texts ? "hidden" : undefined),
        copyOf: (fn) => (places.has(fn) ? shortOnes.get(places.get(fn)!) : copies ? fn : undefined),
      };
    },
  };
}

function libraryFacts(
  module: Uint8Array,
  given: readonly number[],
  system: string,
  library: () => TranslatedModule,
  objects?: NativeObjectStore,
): LibraryFacts {
  const question = `library:${system}:${createHash("sha256").update(module).digest("hex")}`;
  const kept = objects && readObject(objects, question);
  if (kept) return JSON.parse(Buffer.from(kept).toString()) as LibraryFacts;
  const { functions, imported, mayThrow } = library();
  const facts: LibraryFacts = {
    texts: Object.fromEntries(functions.map((fn) => [fn.head, digest(fn)])),
    throwing: given.filter((place) => mayThrow(imported + place)),
    short: given.flatMap((place) => {
      const fn = functions[imported + place]!;
      return fn.body.length <= SHORT_BODY ? [[place, fn] as const] : [];
    }),
  };
  if (objects) writeObject(objects, question, Buffer.from(JSON.stringify(facts)));
  return facts;
}
