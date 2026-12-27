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
import { MODULE_HEADER, readCustomSections, readSections, readU32 } from "./wasm-sections.js";

/** The sections of a program part, in their order in a module. */
const ORDER = [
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

/** The function that calls `starts` in their order, as an entry of the code section. */
function startBody(starts: readonly number[]): MovedEntries {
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
  return { count: 1, bytes: code.finish() };
}

const lengthOf = (vector: Uint8Array): number => readU32(vector, 0, "vector").value;

/** The type of the function at `position` in the content of a function section. */
function typeAt(functions: Uint8Array, position: number): number {
  let { value: type, next } = readU32(functions, readU32(functions, 0, "vector").next, "type");
  for (; position > 0; position--) ({ value: type, next } = readU32(functions, next, "type"));
  return type;
}

class PartJoiner {
  readonly #sections = new JoinedSections();
  readonly #names = new Map<number, Uint8Array>();
  readonly #starts: number[] = [];
  /** The type of a start function; those of all parts have it. */
  #startType: number | undefined;
  #imports: Uint8Array | undefined;
  readonly #first: Readonly<Record<ImmediateKind, number>>;
  /** How far the entries of the next part move. */
  readonly #distance: Record<ImmediateKind, number> = { type: 0, func: 0, global: 0, tag: 0 };

  constructor(start: ModuleStart) {
    this.#first = { type: start.types, func: start.functions, global: start.globals, tag: start.tags };
  }

  readonly #move = (kind: ImmediateKind, index: number): number =>
    index < this.#first[kind] ? index : index + this.#distance[kind];

  add(part: Uint8Array, isLast: boolean): void {
    const contents = new Map(readSections(part, "a program part").map(({ id, content }) => [id, content]));
    this.#takeImports(contents.get(SECTION.import));
    this.#takeStart(contents.get(SECTION.start), contents.get(SECTION.function));
    for (const id of [SECTION.import, SECTION.start, SECTION.custom]) contents.delete(id);
    if (!isLast) contents.delete(SECTION.export);
    for (const [id, content] of contents) this.#sections.add(id, movedEntries(id, content, this.#move));
    for (const [index, name] of functionNames(part)) this.#names.set(this.#move("func", index), name);
    for (const [kind, id] of KINDS) {
      const content = contents.get(id);
      if (content) this.#distance[kind] += kind === "type" ? typeCount(content) : lengthOf(content);
    }
  }

  /** Each part imports a number of the library's first functions, always the same ones: the longest list serves all. */
  #takeImports(content: Uint8Array | undefined): void {
    if (content && (!this.#imports || lengthOf(content) > lengthOf(this.#imports))) this.#imports = content;
  }

  #takeStart(content: Uint8Array | undefined, functions: Uint8Array | undefined): void {
    if (!content) return;
    const index = readU32(content, 0, "start").value;
    this.#starts.push(this.#move("func", index));
    this.#startType ??= this.#move("type", typeAt(functions!, index - this.#first.func));
  }

  finish(): Uint8Array {
    const start = this.#first.func + this.#distance.func;
    if (this.#startType !== undefined) {
      const type = new WasmEncoder();
      type.u32(this.#startType);
      this.#sections.add(SECTION.function, { count: 1, bytes: type.finish() });
      this.#sections.add(SECTION.code, startBody(this.#starts));
    }
    const enc = new WasmEncoder();
    enc.bytes(MODULE_HEADER);
    for (const id of ORDER) {
      if (id === SECTION.import) {
        if (this.#imports) enc.section(id, (section) => section.bytes(this.#imports!));
      } else if (id === SECTION.start) {
        if (this.#startType !== undefined) enc.section(id, (section) => section.u32(start));
      } else this.#sections.write(id, enc);
    }
    writeNames(this.#names, enc);
    return enc.finish();
  }
}

/**
 * The parts as one, which `appendModule` puts on the library. `start` says how many entries the library has, its
 * functions counted with its imports. The host sees the exports of the last part only: the others are for the parts
 * behind them.
 */
export function joinParts(parts: readonly Uint8Array[], start: ModuleStart): Uint8Array {
  const joiner = new PartJoiner(start);
  for (const [position, part] of parts.entries()) joiner.add(part, position === parts.length - 1);
  return joiner.finish();
}
