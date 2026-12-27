// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) A program in parts, each compiled alone on the same library. A part is kept by itself and joined with the
// others in a moment, so after an edit only the part that has it is compiled again.

import { appendModule } from "../emit/append-module.js";
import { joinParts } from "../emit/join-parts.js";
import { readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import type { WasmModule } from "../ir/types.js";
import type { Instr } from "../wasm/model/instructions.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import {
  type CompiledLibrary,
  emitBehindLibrary,
  type ProgramOnLibrary,
  startBehindLibrary,
} from "./program-library.js";

const SECTION_NAME = "js2.part";
/** The key of `__library_init` (`program-startup-adapter.ts`), which starts the library. */
const LIBRARY_START = "physical:library-startup";
/** The name of the function that stores what the library asks of the program. */
const STORES_VALUES = "__library_values";

/** What `appendModule` has to know of a part. */
interface PartUse {
  readonly imported: number;
  /** The functions of the library it can reach; without them, it may reach each. */
  readonly kept?: readonly number[];
}

/**
 * `program` without the two calls that begin its start: they store what the library asks of the program, and start the
 * library. The first part has done both, for the whole program (`startPart`).
 */
function withoutLibraryStart(program: WasmModule, library: CompiledLibrary): WasmModule {
  const { functions: end } = startBehindLibrary(library);
  const functions = library.prefix.resources.filter(({ kind }) => kind === "function");
  const start = end - functions.length + functions.findIndex(({ key }) => key === LIBRARY_START);
  const { length: imported } = program.imports;
  const values = imported + program.functions.findIndex(({ name }) => name === STORES_VALUES);
  const calls = (instr: Instr, target: number): boolean =>
    instr.op === "call" && physicalFunctionIndex(program, instr.funcIdx) === target;
  return {
    ...program,
    functions: program.functions.map((fn, position) =>
      imported + position >= end && fn.body.some((instr) => calls(instr, start))
        ? { ...fn, body: fn.body.filter((instr) => !calls(instr, start) && !calls(instr, values)) }
        : fn,
    ),
  };
}

/** One part of a program for `linkParts`, and a module that has only this part: it is there to be checked, not to run. */
export function emitPart(placed: ProgramOnLibrary): { readonly binary: Uint8Array; readonly programPart: Uint8Array } {
  const { library } = placed;
  const module = library.part?.isFirst ? placed.module : withoutLibraryStart(placed.module, library);
  const { rest, use } = emitBehindLibrary({ ...placed, module });
  const record: PartUse = { imported: use.imported, kept: use.kept && [...use.kept] };
  return {
    binary: appendModule(library.module, rest, use),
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
