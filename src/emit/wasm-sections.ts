// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The sections of a finished module, read with every length checked: the module may come from a file.

import { WasmEncoder } from "./encoder.js";
import { SECTION } from "./opcodes.js";

const NAME = new TextDecoder("utf-8", { fatal: true });
const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
export const MODULE_HEADER_LENGTH = HEADER.length;

export interface WasmSection {
  readonly id: number;
  /** Where the section starts in the module, with its id. */
  readonly start: number;
  readonly content: Uint8Array;
}

export interface WasmCustomSection {
  readonly name: string;
  readonly start: number;
  readonly payload: Uint8Array;
}

/** The unsigned LEB128 number at `offset`, and the offset after it. `label` names it in an error. */
export function readU32(bytes: Uint8Array, offset: number, label: string): { value: number; next: number } {
  let value = 0;
  for (let count = 0; count < 5 && offset + count < bytes.length; count++) {
    const byte = bytes[offset + count]!;
    if (count === 4 && (byte & 0x7f) > 0x0f) throw new Error(`Wasm ${label} length overflows u32`);
    value += (byte & 0x7f) * 2 ** (7 * count);
    if ((byte & 0x80) === 0) return { value, next: offset + count + 1 };
  }
  throw new Error(`malformed Wasm ${label} length`);
}

/** `artifact` names the module in an error. */
export function readSections(module: Uint8Array, artifact: string): WasmSection[] {
  const differs = HEADER.findIndex((byte, index) => module[index] !== byte);
  if (differs >= 0)
    throw new Error(`${artifact} ${differs < 4 ? "is not a Wasm binary" : "has an unsupported Wasm version"}`);
  const sections: WasmSection[] = [];
  for (let start = HEADER.length; start < module.length; ) {
    const { value, next } = readU32(module, start + 1, "section");
    const end = next + value;
    if (end > module.length) throw new Error("malformed Wasm section length");
    sections.push({ id: module[start]!, start, content: module.subarray(next, end) });
    start = end;
  }
  return sections;
}

export function readCustomSections(module: Uint8Array, artifact: string): WasmCustomSection[] {
  return readSections(module, artifact)
    .filter(({ id }) => id === SECTION.custom)
    .map(({ start, content }) => {
      const { value, next } = readU32(content, 0, "custom section name");
      const end = next + value;
      if (end > content.length) throw new Error("malformed Wasm custom section name");
      return { name: NAME.decode(content.subarray(next, end)), start, payload: content.subarray(end) };
    });
}

/** `module` with one more custom section, at its end. */
export function withCustomSection(module: Uint8Array, name: string, payload: Uint8Array): Uint8Array {
  const enc = new WasmEncoder();
  enc.bytes(module);
  enc.section(SECTION.custom, (section) => {
    section.name(name);
    section.bytes(payload);
  });
  return enc.finish();
}

/** What the custom section "name" holds for functions, in the order of their indices. */
export function writeFunctionNames(
  section: WasmEncoder,
  names: readonly { readonly index: number; readonly name: string }[],
): void {
  const FUNCTIONS = 1;
  section.section(FUNCTIONS, (part) =>
    part.vector([...names], ({ index, name }) => {
      part.u32(index);
      part.name(name);
    }),
  );
}

/** `module` with `payload` in the place of what `section` holds. Behind the code, so that no address in a source map moves. */
export function withReplacedSection(
  module: Uint8Array,
  { name, start, payload: old }: WasmCustomSection,
  payload: Uint8Array,
): Uint8Array {
  const end = old.byteOffset - module.byteOffset + old.length;
  const others = new Uint8Array(module.length - (end - start));
  others.set(module.subarray(0, start));
  others.set(module.subarray(end), start);
  return withCustomSection(others, name, payload);
}

/** Writes one vector with the entries of both. */
export function joinVectors(first: Uint8Array, second: Uint8Array, enc: WasmEncoder): void {
  const [a, b] = [readU32(first, 0, "vector"), readU32(second, 0, "vector")];
  enc.u32(a.value + b.value);
  enc.bytes(first.subarray(a.next));
  enc.bytes(second.subarray(b.next));
}
