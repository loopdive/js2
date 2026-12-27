// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A module that goes on from the memory of a running one: what it did until then is not done again.

import { WasmEncoder } from "../emit/encoder.js";
import { SECTION } from "../emit/opcodes.js";
import { MODULE_HEADER_LENGTH, readSections } from "../emit/wasm-sections.js";

const PAGE = 65536;
/** So many zeros cost more bytes than a new segment does. */
const WORTH_A_GAP = 16;

/**
 * `module` starts with the contents of `memory` from address `start`; below it lies the free stack. The module must have
 * one memory of its own and keep no state outside of it: its variables have the values that they start with.
 */
export function withStoredMemory(module: Uint8Array, memory: Uint8Array, start: number): Uint8Array {
  const enc = new WasmEncoder();
  enc.bytes(module.subarray(0, MODULE_HEADER_LENGTH));
  for (const { id, content } of readSections(module, "the module")) {
    if (id === SECTION.data) continue;
    enc.section(id, (section) => {
      if (id !== SECTION.memory) return section.bytes(content);
      section.u32(1);
      section.byte(0);
      section.u32(memory.length / PAGE);
    });
  }
  const parts = [...filledParts(memory, start)];
  enc.section(SECTION.data, (section) => {
    section.u32(parts.length);
    for (const [from, to] of parts) {
      section.byte(0);
      section.byte(0x41); // i32.const
      section.i32(from);
      section.byte(0x0b); // end
      section.u32(to - from);
      section.bytes(memory.subarray(from, to));
    }
  });
  return enc.finish();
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
