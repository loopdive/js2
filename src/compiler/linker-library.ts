// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10767) A library in linear memory whose functions the linker adds to a program. The first program on it keeps all of
// them, and its module is what the linker takes them from. In a later one a library function has no code, only what the
// analyses of the backend ask about it. That is right only if the backend would lower the library in the same way for
// it, which `KeptLibrary` finds out.

import type { KeptLibrary, StoredLibrary } from "../backend/linear/kept-library.js";
import { codeWithFacts } from "../backend/linear/stored-facts.js";
import { movedInstructions } from "../wasm/model/moved-indices.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import { type NeutralProgram, readOddNumbers, withOddNumbers } from "./library-bodies.js";
import { readRecord, withRecord } from "./module-record.js";

/** What a compile gets and leaves. */
export interface LinkerLibrary {
  readonly stored?: StoredLibrary;
  /** For which library the program was lowered: none if it was compiled whole, false if this one does not fit it. */
  serves?: StoredLibrary | false;
}

/** What outlives the first program: its module, and what the compiler keeps of the library. */
export interface LinkedModule {
  readonly module: Uint8Array;
  readonly stored: StoredLibrary;
}

const SECTION = "js2-linked-library";
const FORMAT = 1;

export const encodeLinked = ({ module, stored }: LinkedModule): Uint8Array =>
  withRecord(module, { name: SECTION, format: FORMAT, text: JSON.stringify(stored, withOddNumbers) });

export function decodeLinked(file: Uint8Array): LinkedModule {
  const { module, text } = readRecord(file, SECTION, FORMAT);
  return { module, stored: JSON.parse(text, readOddNumbers) as StoredLibrary };
}

/** The dispatchers that a tail call of the program copies. */
const dispatchers = (program: NeutralProgram): ReadonlySet<number> =>
  new Set(program.invocationContext?.adapters.map((handle) => physicalFunctionIndex(program, handle)));

/** `program` before its passes: of its first `count` functions, the library's, it has only the code that they copy. */
export function withoutLibraryCode(program: NeutralProgram, count: number): NeutralProgram {
  const copied = dispatchers(program);
  const functions = program.functions.map((fn, index) =>
    index >= count || copied.has(index) ? fn : { ...fn, locals: [], body: [{ op: "unreachable" } as const] },
  );
  return { ...program, functions };
}

/** Which functions a program on the library lacks. */
export const givenPlaces = ({ added }: StoredLibrary): readonly number[] =>
  added.flatMap((fn, place) => (fn ? [place] : []));

/** The globals that the functions left out write. */
export const writtenByLibrary = ({ functions }: StoredLibrary): ReadonlySet<number> =>
  new Set(functions.flatMap((fn) => ("facts" in fn ? (fn.facts.writtenGlobals ?? []) : [])));

/** `program` after its passes, with what the backend asks about the library. What passes added to that comes last. */
export function withStoredLibrary(
  program: NeutralProgram,
  { functions }: StoredLibrary,
  count: number,
): NeutralProgram {
  const behind = program.functions.length - count;
  const indexOf = (place: number): number => (place < count ? place : place + behind);
  const placed = functions.map((fn) => {
    const body =
      "facts" in fn
        ? codeWithFacts(fn.facts, indexOf)
        : movedInstructions(fn.body, (kind, index) => (kind === "function" ? indexOf(index) : index));
    return { ...fn, body };
  });
  return {
    ...program,
    functions: [...placed.slice(0, count), ...program.functions.slice(count), ...placed.slice(count)],
  };
}

/** What a program leaves that was just lowered with all functions of its library. */
export function storeLibrary(program: NeutralProgram, kept: KeptLibrary): StoredLibrary {
  const copied = dispatchers(program);
  return kept.store(
    (index) => copied.has(index),
    (handle) => physicalFunctionIndex(program, handle),
  );
}
