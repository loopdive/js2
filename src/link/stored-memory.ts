// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A module that goes on from the memory of a running one: what it did until then is not done again.

import { WasmEncoder } from "../emit/encoder.js";
import { OP, SECTION } from "../emit/opcodes.js";
import { MODULE_HEADER, readSections } from "../emit/wasm-sections.js";
import { ByteReader } from "./byte-reader.js";
import { PAGE, type SharedImport, sharedSnapshot } from "./shared-snapshot.js";

/** So many zeros cost more bytes than a new segment does. */
const WORTH_A_GAP = 16;

/**
 * `module` starts with the contents of `memory` from address `start`; below it lies the free stack. The module must have
 * one private or WASI shared memory. Its globals restart with their original values. Only the exports accepted by
 * `exported` stay.
 */
export function withStoredMemory(
  module: Uint8Array,
  memory: Uint8Array,
  start: number,
  exported: (name: string) => boolean,
  shared?: SharedImport & { guard: number },
): Uint8Array {
  const enc = new WasmEncoder();
  enc.bytes(MODULE_HEADER);
  const sections = readSections(module, "the module");
  const threaded = shared && sharedSnapshot(sections, shared, memory, start);
  for (const part of sections) {
    const { id, content } = part;
    if (!threaded && (id === SECTION.data || id === SECTION.dataCount)) continue;
    enc.section(id, (section) => {
      if (id === SECTION.export) return copyExports(content, section, exported);
      if (threaded) return threaded.write(part, section);
      if (id !== SECTION.memory) return section.bytes(content);
      section.u32(1);
      section.byte(0);
      section.u32(memory.length / PAGE);
    });
  }
  if (threaded) threaded.finish(enc);
  else activeSegments(enc, memory, start);
  return enc.finish();
}

function activeSegments(enc: WasmEncoder, memory: Uint8Array, start: number) {
  const parts = [...filledParts(memory, start)];
  enc.section(SECTION.data, (section) => {
    section.u32(parts.length);
    for (const [from, to] of parts) {
      section.byte(0);
      section.byte(OP.i32_const);
      section.i32(from);
      section.byte(OP.end);
      section.u32(to - from);
      section.bytes(memory.subarray(from, to));
    }
  });
}

function copyExports(content: Uint8Array, section: WasmEncoder, exported: (name: string) => boolean): void {
  const reader = new ByteReader(content);
  const entries = Array.from({ length: reader.u32() }, () => ({
    name: reader.name(),
    kind: reader.byte(),
    index: reader.u32(),
  }));
  section.vector(
    entries.filter(({ name }) => exported(name)),
    ({ name, kind, index }) => {
      section.name(name);
      section.byte(kind);
      section.u32(index);
    },
  );
}

/** The parts of the memory that are not zero, whole words at a time. */
function* filledParts(memory: Uint8Array, start: number): Generator<readonly [number, number]> {
  const words = new Uint32Array(memory.buffer, memory.byteOffset, memory.length / 4);
  let from = -1;
  let last = 0;
  for (let index = start / 4; index < words.length; index++) {
    if (words[index] === 0) continue;
    if (from >= 0 && (index - last) * 4 > WORTH_A_GAP) {
      yield [from * 4, (last + 1) * 4];
      from = -1;
    }
    if (from < 0) from = index;
    last = index;
  }
  if (from >= 0) yield [from * 4, (last + 1) * 4];
}
