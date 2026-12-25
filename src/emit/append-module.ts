// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8635) A module that starts with the entries of another one. Each index of the second module already counts the
// entries of the first, so sections are joined without a look into them.

import { WasmEncoder } from "./encoder.js";
import { SECTION } from "./opcodes.js";
import { MODULE_HEADER_LENGTH, readSections, readU32 } from "./wasm-sections.js";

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

/** The sections a library can have (`prefixOf` refuses the others). Each is a vector, so two of them join. */
const LIBRARY_SECTIONS: ReadonlySet<number> = new Set([
  SECTION.type,
  SECTION.function,
  SECTION.tag,
  SECTION.global,
  SECTION.element,
  SECTION.code,
]);

/** One vector with the entries of both. */
function joinVectors(first: Uint8Array, second: Uint8Array, enc: WasmEncoder): void {
  const [a, b] = [first, second].map((vector) => readU32(vector, 0, "vector")) as [
    ReturnType<typeof readU32>,
    ReturnType<typeof readU32>,
  ];
  enc.u32(a.value + b.value);
  enc.bytes(first.subarray(a.next));
  enc.bytes(second.subarray(b.next));
}

/** No locals, `unreachable`, `end`: a body of any type. */
const EMPTY_BODY = Uint8Array.of(0x00, 0x00, 0x0b);

/** The content of a code section with only the bodies of `kept`. The others stay as empty entries, so no index moves. */
function withBodiesOf(code: Uint8Array, kept: ReadonlySet<number>): Uint8Array {
  const enc = new WasmEncoder();
  const { value: count, next } = readU32(code, 0, "vector");
  enc.u32(count);
  for (let index = 0, at = next; index < count; index++) {
    const size = readU32(code, at, "function body");
    const end = size.next + size.value;
    const body = kept.has(index) ? code.subarray(size.next, end) : EMPTY_BODY;
    enc.u32(body.length);
    enc.bytes(body);
    at = end;
  }
  return enc.finish();
}

/**
 * `rest` holds what comes after the entries of `library` (`emitBinary` with a start). It uses the functions `kept` of
 * the library, or may use each of them.
 */
export function appendModule(library: Uint8Array, rest: Uint8Array, kept?: ReadonlySet<number>): Uint8Array {
  const held = readSections(library, "the library")
    .filter(({ id }) => id !== SECTION.custom)
    .map((section) =>
      kept && section.id === SECTION.code ? { ...section, content: withBodiesOf(section.content, kept) } : section,
    );
  const added = readSections(rest, "the program");
  const foreign = held.find(({ id }) => !LIBRARY_SECTIONS.has(id));
  if (foreign) throw new Error(`a library with a section ${foreign.id} cannot carry a program`);
  const enc = new WasmEncoder();
  enc.bytes(library.subarray(0, MODULE_HEADER_LENGTH));
  for (const id of SECTION_ORDER) {
    const first = held.find((section) => section.id === id)?.content;
    const contents = added.filter((section) => section.id === id).map(({ content }) => content);
    if (!first) for (const content of contents) enc.section(id, (s) => s.bytes(content));
    else if (contents[0]) enc.section(id, (s) => joinVectors(first, contents[0]!, s));
    else enc.section(id, (s) => s.bytes(first));
  }
  return enc.finish();
}
