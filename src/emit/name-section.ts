// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { Reader } from "../wasm/code-immediates.js";
import { WasmEncoder } from "./encoder.js";
import { SECTION } from "./opcodes.js";

const NAME_SECTION = "name";
/** The subsection with the names of functions. */
const FUNCTION_NAMES = 1;

/** The function names in the payload of a name section, by index. */
export function readFunctionNames(payload: Uint8Array): Map<number, string> {
  const names = new Map<number, string>();
  const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
  const sections = new Reader(payload);
  while (sections.pos < payload.length) {
    const id = sections.byte();
    const content = sections.blob();
    if (id !== FUNCTION_NAMES) continue;
    const entries = new Reader(content);
    for (let left = entries.u32(); left > 0; left--) {
      const index = entries.u32();
      if (names.has(index)) throw new Error("duplicate function index");
      names.set(index, decoder.decode(entries.blob()));
    }
    if (entries.pos !== content.length) throw new Error("invalid name section");
  }
  return names;
}

/** Writes a name section with `names`, which are in the order of their indices. */
export function writeFunctionNames(names: ReadonlyMap<number, string>, enc: WasmEncoder): void {
  if (names.size === 0) return;
  enc.section(SECTION.custom, (section) => {
    section.name(NAME_SECTION);
    section.section(FUNCTION_NAMES, (entries) => {
      entries.u32(names.size);
      for (const [index, name] of names) {
        entries.u32(index);
        entries.name(name);
      }
    });
  });
}
