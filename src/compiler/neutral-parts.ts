// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10172) Parts of a program for a backend that numbers types, functions and addresses over the whole program. A part
// is kept before the step of the backend (`library-bodies.ts`), where only indices tell in which module code is, and
// all parts are lowered together. The counterpart for finished modules is `linked-parts.ts`.

import { retypeDefinition } from "../backend/wasmgc/program/retype-module.js";
import { MODULE_HEADER, readCustomSections, withCustomSection } from "../emit/wasm-sections.js";
import { type IndexKind, type MoveIndex, movedValueType } from "../wasm/model/moved-indices.js";
import type { GlobalDef, TagDef, TypeDef, WasmFunction } from "../wasm/model/module-records.js";
import { indexPhysicalTypes } from "../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import { type NeutralProgram, restoreBodies, storeBodies } from "./library-bodies.js";

/** How many entries of each kind a program begins with that are its library's. */
export type LibraryEnd = Readonly<Record<IndexKind, number>>;

/** What a part has behind the entries of the library, beside its bodies. */
interface PartEntries {
  readonly types: readonly TypeDef[];
  readonly functions: readonly Omit<WasmFunction, "locals" | "body">[];
  readonly globals: readonly Omit<GlobalDef, "init">[];
  readonly tags: readonly TagDef[];
  readonly start: number;
}

const SECTION_NAME = "js2.neutral-part";
/** What would have to be merged, and no part has. */
const UNSUPPORTED = ["imports", "tables", "elements", "memories", "dataSegments"] as const;

/** `program` as a module without code of its own that holds the entries behind the library's. */
export function storePart(program: NeutralProgram, end: LibraryEnd): Uint8Array {
  const unsupported = UNSUPPORTED.find((population) => program[population].length > 0);
  if (unsupported) throw new Error(`a part of a program cannot have ${unsupported}`);
  if (program.startFuncIdx === undefined) throw new Error("a part of a program has to start");
  const functions = program.functions.slice(end.function);
  const globals = program.globals.slice(end.global);
  const entries: PartEntries = {
    types: program.types.slice(end.type),
    functions: functions.map(({ locals: _locals, body: _body, ...fn }) => fn),
    globals: globals.map(({ init: _init, ...global }) => global),
    tags: program.tags.slice(end.tag),
    start: physicalFunctionIndex(program, program.startFuncIdx),
  };
  const bodies = storeBodies({ functions, globals }, (kind, index) =>
    kind === "function" ? physicalFunctionIndex(program, index) : index,
  );
  const text = `${JSON.stringify(entries)}\n${bodies}`;
  return withCustomSection(new Uint8Array(MODULE_HEADER), SECTION_NAME, new TextEncoder().encode(text));
}

/** The program and the function that starts it, with the entries of `part` behind its own. */
function withPart(
  program: NeutralProgram,
  part: Uint8Array,
  end: LibraryEnd,
): { program: NeutralProgram; start: number } {
  const section = readCustomSections(part, "a program part").find(({ name }) => name === SECTION_NAME);
  if (!section) throw new Error("this module is no neutral part of a program");
  const [head, text] = new TextDecoder().decode(section.payload).split("\n");
  const { types, functions, globals, tags, start } = JSON.parse(head!) as PartEntries;
  const next: LibraryEnd = {
    type: indexPhysicalTypes(program.types).entries.length,
    function: program.functions.length,
    global: program.globals.length,
    tag: program.tags.length,
  };
  const move: MoveIndex = (kind, index) => (index < end[kind] ? index : index - end[kind] + next[kind]);
  const moveType = (index: number): number => move("type", index);
  const bodies = restoreBodies(text!, move);
  const joined = {
    ...program,
    types: [
      ...program.types,
      ...types.map((type) => retypeDefinition(type, (value) => movedValueType(value, move), moveType)),
    ],
    functions: [
      ...program.functions,
      ...functions.map((fn, index) => ({ ...fn, typeIdx: moveType(fn.typeIdx), ...bodies.functions[index]! })),
    ],
    globals: [
      ...program.globals,
      ...globals.map((global, index) => ({
        ...global,
        type: movedValueType(global.type, move),
        init: bodies.globals[index]!,
      })),
    ],
    tags: [...program.tags, ...tags.map((tag) => ({ ...tag, typeIdx: moveType(tag.typeIdx) }))],
  };
  return { program: joined, start: move("function", start) };
}

/**
 * `last` with the `parts` before it, which start first and in their order. Its own entries keep their places, and the
 * others come behind them. The host sees its exports only.
 */
export function joinNeutralParts(last: NeutralProgram, parts: readonly Uint8Array[], end: LibraryEnd): NeutralProgram {
  const { startFuncIdx } = last;
  if (startFuncIdx === undefined) throw new Error("the last part of a program has to start");
  let program = last;
  const starts: number[] = [];
  for (const part of parts) {
    const joined = withPart(program, part, end);
    program = joined.program;
    starts.push(joined.start);
  }
  const { typeIdx } = last.functions[physicalFunctionIndex(last, startFuncIdx)]!;
  const body = [...starts, startFuncIdx].map((funcIdx) => ({ op: "call" as const, funcIdx }));
  const start = { name: "__start_parts", typeIdx, locals: [], body, exported: false };
  return { ...program, functions: [...program.functions, start], startFuncIdx: program.functions.length };
}
