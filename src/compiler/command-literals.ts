// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Let commands differing only in startup arguments or comparison bounds share a Binaryen input. Until
// binding, each literal is independently writable by the host before the first call.
// A command has no start function and imports only functions (checked by commandParts).

import {
  BRANCH_HINT_SECTION,
  decodeBranchHints,
  writeBranchHintSection,
  type BranchHint,
  type BranchHints,
} from "../emit/branch-hint-section.js";
import { WasmEncoder } from "../emit/encoder.js";
import { OP, SECTION, TYPE } from "../emit/opcodes.js";
import { MODULE_HEADER, readSections, type WasmSection } from "../emit/wasm-sections.js";
import { ByteReader } from "../link/byte-reader.js";
import { Reader, visitGlobalValues } from "../wasm/code-immediates.js";
import { commandArguments } from "./command-arguments.js";

const prefix = "__js2_literal_";

function zero(value: Uint8Array) {
  return value[0] === OP.i32_const
    ? [TYPE.i32, 1, OP.i32_const, 0, OP.end]
    : [TYPE.f64, 1, OP.f64_const, 0, 0, 0, 0, 0, 0, 0, 0, OP.end];
}

function replace(
  sections: WasmSection[],
  replacements: Map<number, Uint8Array>,
  branch?: { section: WasmSection; hints: BranchHints },
) {
  const out = new WasmEncoder();
  out.bytes(MODULE_HEADER);
  for (const section of sections) {
    if (section === branch?.section) {
      writeBranchHintSection(branch.hints, out);
      continue;
    }
    const { id, content } = section;
    const bytes = replacements.get(id) ?? content;
    out.byte(id);
    out.u32(bytes.length);
    out.bytes(bytes);
  }
  return out.finish();
}

function append(payload: Uint8Array, count: number, write: (out: WasmEncoder, index: number) => void) {
  const reader = new Reader(payload);
  const out = new WasmEncoder();
  out.u32(reader.u32() + count);
  out.bytes(payload.subarray(reader.pos));
  for (let i = 0; i < count; i++) write(out, i);
  return out.finish();
}

/** Called only for a validated command. Branch hints are body-relative. */
export function commandLiterals(code: Uint8Array) {
  const sections = readSections(code, "command");
  let metadata;
  let hintSection: WasmSection | undefined;
  const hints = new Map<number, readonly BranchHint[]>();
  for (const section of sections) {
    const { id, content } = section;
    if (id !== SECTION.custom) continue;
    const reader = new ByteReader(content);
    const name = reader.name();
    if (name === BRANCH_HINT_SECTION) {
      if (hintSection) return;
      hintSection = section;
      for (const [index, branches] of decodeBranchHints(content.subarray(reader.pos))) hints.set(index, branches);
      // Only relocate the canonical form emitted by this compiler.
      const copy = new WasmEncoder();
      writeBranchHintSection(hints, copy);
      const encoded = copy.finish();
      if (!encoded.length || !encoded.every((b, i) => code[section.start + i] === b)) return;
    }
    if (name === "name") metadata = content.subarray(reader.pos);
  }
  const globals = sections.find(({ id }) => id === SECTION.global)?.content;
  const exports = sections.find(({ id }) => id === SECTION.export)?.content;

  if (!globals || !exports || !metadata) return;
  const names = new ByteReader(exports);
  for (let n = names.u32(); n; n--) {
    if (names.name().startsWith(prefix) || names.byte() === 3) return;
    names.u32();
  }
  const base = new Reader(globals).u32();
  const branch = hintSection && { section: hintSection, hints };
  const plan = commandArguments(sections, metadata, base, hints);
  if (!plan) return;
  const { values, bodies } = plan;
  if (!values.length) {
    const code = replace(sections, new Map([[SECTION.code, bodies]]), branch);
    return { code, bind: (optimized: Uint8Array) => optimized };
  }
  const slots = append(globals, values.length, (out, i) => out.bytes(zero(values[i]!)));
  const labels = append(exports, values.length, (out, i) => {
    out.name(prefix + i);
    out.byte(3);
    out.u32(base + i);
  });
  const inputCode = replace(
    sections,
    new Map([
      [SECTION.code, bodies],
      [SECTION.global, slots],
      [SECTION.export, labels],
    ]),
    branch,
  );
  return { code: inputCode, bind: (optimized: Uint8Array) => bind(optimized, values) };
}

/** Binaryen may reorder globals and exports. Only their public names survive as stable identities. */
function bind(optimized: Uint8Array, values: Uint8Array[]) {
  const sections = readSections(optimized, "optimized command");
  const globals = sections.find(({ id }) => id === SECTION.global)?.content;
  const exports = sections.find(({ id }) => id === SECTION.export)?.content;
  if (!globals || !exports) return;
  const names = new ByteReader(exports);
  const count = names.u32();
  if (count < values.length) return;
  const publicNames = new WasmEncoder();
  publicNames.u32(count - values.length);
  const slots = new Map<number, Uint8Array>();
  for (let n = 0; n < count; n++) {
    const at = names.pos;
    const name = names.name();
    const kind = names.byte();
    const index = names.u32();
    if (kind !== 3) {
      publicNames.bytes(exports.subarray(at, names.pos));
      continue;
    }
    const slot = Number(name.slice(prefix.length));
    if (name !== prefix + slot || values[slot] === undefined || slots.has(index)) return;
    slots.set(index, values[slot]);
  }
  if (slots.size !== values.length) return;

  const out = new WasmEncoder();
  let start = 0;
  visitGlobalValues(globals, (at, _op, _, index) => {
    const value = slots.get(index);
    if (value === undefined) return;
    const initial = zero(value);
    if (!initial.every((b, i) => globals[at - 2 + i] === b)) throw new Error("unexpected command literal initializer");
    out.bytes(globals.subarray(start, at - 1));
    out.byte(0); // Private and immutable. Native code generation sees the actual constant.
    out.bytes(value);
    start = at - 2 + initial.length - 1;
    slots.delete(index);
  });
  if (slots.size) return;
  out.bytes(globals.subarray(start));
  return replace(
    sections,
    new Map([
      [SECTION.global, out.finish()],
      [SECTION.export, publicNames.finish()],
    ]),
  );
}
