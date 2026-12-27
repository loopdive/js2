// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10129) The entries of a module's section with other indices, for a module that takes over entries of several.

import { closesBlock, type ImmediateKind, instructionReader } from "../wasm/code-immediates.js";
import { WasmEncoder } from "./encoder.js";
import { SECTION, TYPE } from "./opcodes.js";
import { readU32 } from "./wasm-sections.js";

export type MoveIndex = (kind: ImmediateKind, index: number) => number;
type IndexReader = ReturnType<typeof instructionReader>;

export interface MovedEntries {
  readonly count: number;
  readonly bytes: Uint8Array;
}

/** `bytes`, which `read` reads to their end, with every index immediate moved. */
function moved(bytes: Uint8Array, read: (reader: IndexReader) => void, move: MoveIndex): Uint8Array {
  const reader = instructionReader(bytes, undefined, true);
  read(reader);
  if (reader.r.pos !== bytes.length) throw new Error("a section of a program part has another length than its entries");
  const enc = new WasmEncoder();
  let at = 0;
  for (const { kind, offset, width, value, signed } of reader.out) {
    const index = move(kind, value);
    if (index === value) continue;
    enc.bytes(bytes.subarray(at, offset));
    if (signed) enc.i32(index);
    else enc.u32(index);
    at = offset + width;
  }
  enc.bytes(bytes.subarray(at));
  return enc.finish();
}

function readField({ r, valType }: IndexReader): void {
  valType();
  r.skip(1); // whether it is mutable
}

function readTimes(count: number, read: () => void): void {
  while (count-- > 0) read();
}

/** One entry of the type section, which can be a recursion group of several types. */
function readTypeEntry(reader: IndexReader): void {
  const { r, index, valType } = reader;
  const form = r.byte();
  switch (form) {
    case TYPE.rec:
      readTimes(r.u32(), () => readTypeEntry(reader));
      break;
    case TYPE.sub:
    case TYPE.sub_final:
      readTimes(r.u32(), () => index("type"));
      readTypeEntry(reader);
      break;
    case TYPE.func:
      readTimes(r.u32(), valType);
      readTimes(r.u32(), valType);
      break;
    case TYPE.struct:
      readTimes(r.u32(), () => readField(reader));
      break;
    case TYPE.array:
      readField(reader);
      break;
    default:
      throw new Error(`a program part has a type of the unknown form ${form}`);
  }
}

const EXPORT_KINDS: Readonly<Record<number, ImmediateKind>> = { 0: "func", 3: "global", 4: "tag" };
/** A segment that only declares which functions have references. */
const DECLARATIVE = 3;

const ENTRY_READERS: Readonly<Record<number, (reader: IndexReader) => void>> = {
  [SECTION.type]: readTypeEntry,
  [SECTION.function]: ({ index }) => index("type"),
  [SECTION.tag]({ r, index }) {
    r.skip(1); // the attribute
    index("type");
  },
  [SECTION.global](reader) {
    readField(reader);
    while (!closesBlock(reader.instruction(0)));
  },
  [SECTION.export]({ r, index }) {
    r.blob();
    const kind = EXPORT_KINDS[r.byte()];
    if (!kind) throw new Error("a program part exports a memory or a table");
    index(kind);
  },
  [SECTION.element]({ r, index }) {
    if (r.byte() !== DECLARATIVE) throw new Error("a program part fills a table");
    r.skip(1); // the kind of its elements
    readTimes(r.u32(), () => index("func"));
  },
};

function readBody({ r, valType, instruction }: IndexReader): void {
  readTimes(r.u32(), () => {
    r.u32();
    valType();
  });
  while (r.pos < r.bytes.length) instruction(0);
}

function movedBodies({ r }: IndexReader, count: number, move: MoveIndex): Uint8Array {
  const enc = new WasmEncoder();
  readTimes(count, () => {
    const body = moved(r.blob(), readBody, move);
    enc.u32(body.length);
    enc.bytes(body);
  });
  return enc.finish();
}

/** The entries of the section `id` with the given content. A program part has no other sections than those here. */
export function movedEntries(id: number, content: Uint8Array, move: MoveIndex): MovedEntries {
  const reader = instructionReader(content, undefined, false);
  const count = reader.r.u32();
  if (id === SECTION.code) return { count, bytes: movedBodies(reader, count, move) };
  const readEntry = ENTRY_READERS[id];
  if (!readEntry) throw new Error(`a program part cannot have a section ${id}`);
  const bytes = moved(content.subarray(reader.r.pos), (entries) => readTimes(count, () => readEntry(entries)), move);
  return { count, bytes };
}

/** How many types the content of a type section has, whatever groups they are in. */
export function typeCount(content: Uint8Array): number {
  const reader = instructionReader(content, undefined, false);
  let types = 0;
  readTimes(reader.r.u32(), () => {
    const { r } = reader;
    if (r.bytes[r.pos] !== TYPE.rec) types++;
    else types += readU32(r.bytes, r.pos + 1, "type group").value;
    readTypeEntry(reader);
  });
  return types;
}
