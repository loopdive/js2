// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) A program in parts, each compiled alone on the same library. A part is kept by itself and joined with the
// others in a moment, so after an edit only the part that has it is compiled again.

import { appendModule } from "../emit/append-module.js";
import { joinParts } from "../emit/join-parts.js";
import { readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import {
  type CompiledLibrary,
  emitBehindLibrary,
  type ProgramOnLibrary,
  startBehindLibrary,
} from "./program-library.js";

const SECTION_NAME = "js2.part";

/** What `appendModule` has to know of a part. */
interface PartUse {
  readonly imported: number;
  /** The functions of the library it can reach; without them, it may reach each. */
  readonly kept?: readonly number[];
}

/** One part of a program for `linkParts`, and a module that has only this part: it is there to be checked, not to run. */
export function emitPart(placed: ProgramOnLibrary): { readonly binary: Uint8Array; readonly programPart: Uint8Array } {
  const { rest, use } = emitBehindLibrary(placed);
  const record: PartUse = { imported: use.imported, kept: use.kept && [...use.kept] };
  return {
    binary: appendModule(placed.library.module, rest, use),
    programPart: withCustomSection(rest, SECTION_NAME, new TextEncoder().encode(JSON.stringify(record))),
  };
}

function useOf(part: Uint8Array): PartUse {
  const section = readCustomSections(part, "a program part").find(({ name }) => name === SECTION_NAME);
  if (!section) throw new Error("this module is no part of a program");
  return JSON.parse(new TextDecoder().decode(section.payload)) as PartUse;
}

/** The program of `parts`, which start in their order. */
export function linkParts(library: CompiledLibrary, parts: readonly Uint8Array[]): Uint8Array {
  const uses = parts.map(useOf);
  const imported = Math.max(...uses.map((use) => use.imported));
  const keepsAll = uses.some(({ kept }) => kept === undefined);
  const kept = keepsAll ? undefined : new Set(uses.flatMap((use) => use.kept!));
  return appendModule(library.module, joinParts(parts, startBehindLibrary(library)), { kept, imported });
}
