// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8635) A module that starts with the entries of another one. Each index of the second module already counts the
// entries of the first, so sections are joined without a look into them.

import { WasmEncoder } from "./encoder.js";
import { SECTION } from "./opcodes.js";
import { joinVectors, MODULE_HEADER, readSections, readU32, type WasmSection } from "./wasm-sections.js";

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

/** No locals, `unreachable`, `end`: a body of any type. */
const EMPTY_BODY = Uint8Array.of(0x00, 0x00, 0x0b);

/** The content of a code section with only the bodies of `kept`. The others stay as empty entries, so no index moves. */
function withBodiesOf(code: Uint8Array, { kept, replacement, imported }: LibraryUse): Uint8Array {
  const enc = new WasmEncoder();
  const { value: count, next } = readU32(code, 0, "vector");
  enc.u32(count - imported);
  for (let index = 0, at = next; index < count; index++) {
    const size = readU32(code, at, "function body");
    const end = size.next + size.value;
    if (index >= imported) {
      const body = kept && !kept.has(index) ? EMPTY_BODY : code.subarray(size.next, end);
      enc.sized(replacement?.index === index ? replacement.body : body);
    }
    at = end;
  }
  return enc.finish();
}

/** The vector `content` without its first `count` entries, each of which ends where `endOf` says. */
function withoutFirst(content: Uint8Array, count: number, endOf: (at: number) => number): Uint8Array {
  if (!count) return content;
  const enc = new WasmEncoder();
  const { value, next } = readU32(content, 0, "vector");
  let at = next;
  for (let index = 0; index < count; index++) at = endOf(at);
  enc.u32(value - count);
  enc.bytes(content.subarray(at));
  return enc.finish();
}

interface LibraryUse {
  /** A library entry that delegates to a numeric engine linked behind the program. */
  readonly replacement?: { readonly index: number; readonly body: Uint8Array };
  /** The functions of the library that the rest uses; without them, it may use each. */
  readonly kept?: ReadonlySet<number>;
  /** How many of the library's first functions the rest imports instead. */
  readonly imported: number;
}

function usedPart({ id, content }: WasmSection, use: LibraryUse): Uint8Array {
  const { kept, imported, replacement } = use;
  if (id === SECTION.function) return withoutFirst(content, imported, (at) => readU32(content, at, "type").next);
  if (id !== SECTION.code) return content;
  if (kept || replacement) return withBodiesOf(content, use);
  return withoutFirst(content, imported, (at) => {
    const size = readU32(content, at, "function body");
    return size.next + size.value;
  });
}

/** `rest` holds what comes after the entries of `library` (`emitBinary` with a start). */
export function appendModule(library: Uint8Array, rest: Uint8Array, use: LibraryUse = { imported: 0 }): Uint8Array {
  const held = readSections(library, "the library")
    .filter(({ id }) => id !== SECTION.custom)
    .map((section) => ({ ...section, content: usedPart(section, use) }));
  const added = readSections(rest, "the program");
  const foreign = held.find(({ id }) => !LIBRARY_SECTIONS.has(id));
  if (foreign) throw new Error(`a library with a section ${foreign.id} cannot carry a program`);
  const enc = new WasmEncoder();
  enc.bytes(MODULE_HEADER);
  for (const id of SECTION_ORDER) {
    const first = held.find((section) => section.id === id)?.content;
    const contents = added.filter((section) => section.id === id).map(({ content }) => content);
    if (!first) for (const content of contents) enc.section(id, (s) => s.bytes(content));
    else if (contents[0]) enc.section(id, (s) => joinVectors(first, contents[0]!, s));
    else enc.section(id, (s) => s.bytes(first));
  }
  return enc.finish();
}
