// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) Parts of one program, each compiled alone on the same library, as one program on it. A part is what comes
// after the entries of the library (`emitBinary` with a start): an index below the start names an entry of the library
// and stays, any other names one of the part's own and moves behind those of the parts before it.

import type { ImmediateKind } from "../wasm/code-immediates.js";
import type { ModuleStart } from "./binary.js";
import { WasmEncoder } from "./encoder.js";
import { type MovedEntries, movedEntries, typeCount } from "./moved-entries.js";
import { OP, SECTION } from "./opcodes.js";
import { MODULE_HEADER_LENGTH, readCustomSections, readSections, readU32 } from "./wasm-sections.js";

/** The sections whose entries are joined, in their order in a module. */
const JOINED = [
  SECTION.type,
  SECTION.import,
  SECTION.function,
  SECTION.tag,
  SECTION.global,
  SECTION.export,
  SECTION.start,
  SECTION.element,
  SECTION.code,
] as const;

/** What an index of each kind counts. */
const KINDS: readonly (readonly [ImmediateKind, number])[] = [
  ["type", SECTION.type],
  ["func", SECTION.function],
  ["global", SECTION.global],
  ["tag", SECTION.tag],
];

type Counts = Record<ImmediateKind, number>;

class JoinedSections {
  readonly #entries = new Map<number, MovedEntries[]>();

  add(id: number, entries: MovedEntries): void {
    this.#entries.set(id, [...(this.#entries.get(id) ?? []), entries]);
  }

  count(id: number): number {
    return (this.#entries.get(id) ?? []).reduce((sum, { count }) => sum + count, 0);
  }

  write(id: number, enc: WasmEncoder): void {
    const entries = this.#entries.get(id);
    if (!entries) return;
    enc.section(id, (section) => {
      section.u32(this.count(id));
      for (const { bytes } of entries) section.bytes(bytes);
    });
  }
}

/** The function names of a module by index, as `emitBinary` writes them. */
function functionNames(part: Uint8Array): Map<number, Uint8Array> {
  const names = new Map<number, Uint8Array>();
  const payload = readCustomSections(part, "a program part").find(({ name }) => name === "name")?.payload;
  if (!payload) return names;
  const count = readU32(payload, readU32(payload, 1, "name subsection").next, "name map");
  let at = count.next;
  for (let left = count.value; left > 0; left--) {
    const index = readU32(payload, at, "function");
    const size = readU32(payload, index.next, "function name");
    at = size.next + size.value;
    names.set(index.value, payload.subarray(index.next, at));
  }
  return names;
}

function writeNames(names: ReadonlyMap<number, Uint8Array>, enc: WasmEncoder): void {
  const map = new WasmEncoder();
  map.u32(names.size);
  for (const [index, name] of [...names].sort(([a], [b]) => a - b)) {
    map.u32(index);
    map.bytes(name);
  }
  const bytes = map.finish();
  enc.section(SECTION.custom, (section) => {
    section.name("name");
    section.byte(1); // the names of functions
    section.u32(bytes.length);
    section.bytes(bytes);
  });
}

/** Adds the function that starts the parts, in their order. It gets the type of theirs. */
function addStart(sections: JoinedSections, starts: readonly number[], typeIndex: number): void {
  const type = new WasmEncoder();
  type.u32(typeIndex);
  sections.add(SECTION.function, { count: 1, bytes: type.finish() });
  const body = new WasmEncoder();
  body.u32(0); // no locals
  for (const start of starts) {
    body.byte(OP.call);
    body.u32(start);
  }
  body.byte(OP.end);
  const code = new WasmEncoder();
  code.u32(body.length);
  code.bytes(body.finish());
  sections.add(SECTION.code, { count: 1, bytes: code.finish() });
}

/** The type of the function at `position` in the content of a function section. */
function typeAt(functions: Uint8Array, position: number): number {
  let { value: type, next } = readU32(functions, readU32(functions, 0, "vector").next, "type");
  for (; position > 0; position--) ({ value: type, next } = readU32(functions, next, "type"));
  return type;
}

/**
 * The parts as one, which `appendModule` puts on the library. `start` says how many entries the library has, its
 * functions counted with its imports. The host sees the exports of the last part only: the others are for the parts
 * behind them. Each part may import a number of the library's first functions, always the same ones, so the longest list
 * serves all.
 */
export function joinParts(parts: readonly Uint8Array[], start: ModuleStart): Uint8Array {
  const own: Counts = { type: start.types, func: start.functions, global: start.globals, tag: start.tags };
  const moves: Counts = { type: 0, func: 0, global: 0, tag: 0 };
  const joined = new JoinedSections();
  const names = new Map<number, Uint8Array>();
  const starts: number[] = [];
  let startType: number | undefined;
  let imports: Uint8Array | undefined;
  for (const [position, part] of parts.entries()) {
    const sections = new Map(readSections(part, "a program part").map(({ id, content }) => [id, content]));
    sections.delete(SECTION.custom);
    const move = (kind: ImmediateKind, index: number): number => (index < own[kind] ? index : index + moves[kind]);
    const asked = sections.get(SECTION.import);
    if (asked && (!imports || readU32(asked, 0, "vector").value > readU32(imports, 0, "vector").value)) imports = asked;
    sections.delete(SECTION.import);
    const startSection = sections.get(SECTION.start);
    if (startSection) {
      const index = readU32(startSection, 0, "start").value;
      starts.push(move("func", index));
      startType ??= move("type", typeAt(sections.get(SECTION.function)!, index - own.func));
    }
    sections.delete(SECTION.start);
    if (position < parts.length - 1) sections.delete(SECTION.export);
    for (const [id, content] of sections) joined.add(id, movedEntries(id, content, move));
    for (const [index, name] of functionNames(part)) names.set(move("func", index), name);
    for (const [kind, id] of KINDS) {
      const content = sections.get(id);
      if (content) moves[kind] += kind === "type" ? typeCount(content) : readU32(content, 0, "vector").value;
    }
  }
  if (startType !== undefined) addStart(joined, starts, startType);

  const enc = new WasmEncoder();
  enc.bytes(parts[0]!.subarray(0, MODULE_HEADER_LENGTH));
  for (const id of JOINED) {
    if (id === SECTION.import) {
      if (imports) enc.section(id, (section) => section.bytes(imports!));
    } else if (id === SECTION.start) {
      if (startType !== undefined) enc.section(id, (section) => section.u32(own.func + moves.func));
    } else joined.write(id, enc);
  }
  writeNames(names, enc);
  return enc.finish();
}
