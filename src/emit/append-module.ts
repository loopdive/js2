// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8635) A module that starts with the entries of another one. Each index of the second module already counts the
// entries of the first, so sections are joined without a look into them.

import { WasmEncoder } from "./encoder.js";
import { SECTION } from "./opcodes.js";

/** The order of the sections in a module, which is not the order of their ids. */
const SECTION_ORDER = [
  SECTION.type,
  SECTION.import,
  SECTION.function,
  SECTION.table,
  SECTION.memory,
  SECTION.tag,
  SECTION.global,
  SECTION.export,
  SECTION.start,
  SECTION.element,
  SECTION.dataCount,
  SECTION.code,
  SECTION.data,
  SECTION.custom,
];

const HEADER_LENGTH = 8;

interface Cursor {
  readonly bytes: Uint8Array;
  position: number;
}

function readU32(cursor: Cursor): number {
  let value = 0;
  for (let shift = 0; ; shift += 7) {
    const byte = cursor.bytes[cursor.position++]!;
    value += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return value;
  }
}

/** `module` with one more custom section, at its end. */
export function withCustomSection(module: Uint8Array, name: string, content: Uint8Array): Uint8Array {
  const enc = new WasmEncoder();
  enc.bytes(module);
  enc.section(SECTION.custom, (s) => {
    s.name(name);
    s.bytes(content);
  });
  return enc.finish();
}

/** What `withCustomSection` added, and the module without it. */
export function customSection(
  module: Uint8Array,
  name: string,
): { readonly content: Uint8Array; readonly rest: Uint8Array } | undefined {
  const cursor = { bytes: module, position: HEADER_LENGTH };
  while (cursor.position < module.length) {
    const start = cursor.position;
    const id = module[cursor.position++]!;
    const end = readU32(cursor) + cursor.position;
    if (id === SECTION.custom) {
      const nameEnd = readU32(cursor) + cursor.position;
      if (new TextDecoder().decode(module.subarray(cursor.position, nameEnd)) === name)
        return { content: module.subarray(nameEnd, end), rest: module.slice(0, start) };
    }
    cursor.position = end;
  }
  return undefined;
}

/** The contents of each section, by section id. */
function readSections(module: Uint8Array): Map<number, Uint8Array[]> {
  const sections = new Map<number, Uint8Array[]>();
  const cursor = { bytes: module, position: HEADER_LENGTH };
  while (cursor.position < module.length) {
    const id = module[cursor.position++]!;
    const length = readU32(cursor);
    const content = module.subarray(cursor.position, (cursor.position += length));
    sections.set(id, [...(sections.get(id) ?? []), content]);
  }
  return sections;
}

/** One vector with the entries of both. */
function joinVectors(first: Uint8Array, second: Uint8Array, enc: WasmEncoder): void {
  const [a, b] = [first, second].map((bytes) => ({ bytes, position: 0 })) as [Cursor, Cursor];
  enc.u32(readU32(a) + readU32(b));
  enc.bytes(first.subarray(a.position));
  enc.bytes(second.subarray(b.position));
}

/** `rest` holds what comes after the entries of `library` (`emitBinary` with a start). */
export function appendModule(library: Uint8Array, rest: Uint8Array): Uint8Array {
  const enc = new WasmEncoder();
  enc.bytes(library.subarray(0, HEADER_LENGTH));
  const [held, added] = [readSections(library), readSections(rest)];
  for (const id of SECTION_ORDER) {
    const [first] = held.get(id) ?? [];
    const contents = added.get(id) ?? [];
    if (id === SECTION.custom || !first) for (const content of contents) enc.section(id, (s) => s.bytes(content));
    else if (contents[0]) enc.section(id, (s) => joinVectors(first, contents[0]!, s));
    else enc.section(id, (s) => s.bytes(first));
  }
  return enc.finish();
}
