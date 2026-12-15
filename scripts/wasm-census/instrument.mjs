// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/wasm-census/instrument.mjs — the binary rewrite of the call census (#8014, slice 1 of #7986).
//
// instrumentEntries(bytes) copies a module without imports and makes function i add 1 to the i64 at
// address 8 × i of one added memory, exported as `__census_memory`, before anything else it does. The
// counter code takes nothing from the operand stack and leaves nothing on it, and no function, type,
// global or local index moves, so the copy computes what the original computes. A module whose sections
// would change meaning under the rewrite is refused with every reason that applies.

const HEADER = Uint8Array.of(0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00);
const SECTION = { custom: 0, import: 2, function: 3, memory: 5, export: 7, code: 10, data: 11 };
// The non-custom sections in the order the binary format requires (the tag section, 13, precedes globals).
const ORDER = [1, 2, 3, 4, 5, 13, 6, 7, 8, 9, 12, 10, 11];
const MEMORY_EXPORT = "__census_memory";
// The export entry: the name (15 bytes, so its length is one LEB byte), kind memory, memory 0.
const MEMORY_EXPORT_ENTRY = Uint8Array.of(MEMORY_EXPORT.length, ...Buffer.from(MEMORY_EXPORT), 0x02, 0);
const PAGE_BYTES = 65536;
const REF = 0x64;
const REF_NULL = 0x63;
const utf8 = new TextDecoder();

const REFUSALS = [
  [(s) => s.id === SECTION.import, "it has imports; the census instantiates it without any"],
  [(s) => s.id === SECTION.memory, "it already has a memory; the counters need memory 0"],
  [(s) => s.id === SECTION.export && exportNames(s.payload).includes(MEMORY_EXPORT), `it exports ${MEMORY_EXPORT}`],
  [(s) => s.id === SECTION.data && hasActiveSegment(s.payload), "an active data segment would overwrite counters"],
  [(s) => s.id === SECTION.custom && s.name.startsWith("metadata.code."), "metadata.code.* addresses code by offset"],
];

// The two sections that change; every other section is copied as it is.
const REWRITES = { [SECTION.code]: instrumentCode, [SECTION.export]: withMemoryExport };

const refusal = (reasons) => new Error(`census: cannot instrument this module: ${reasons.join("; ")}`);

/** The instrumented copy and every function's index and name (empty when unnamed; names can repeat). */
export function instrumentEntries(bytes) {
  const sections = readSections(bytes);
  const reasons = REFUSALS.filter(([applies]) => sections.some(applies)).map(([, reason]) => reason);
  if (reasons.length > 0) throw refusal(reasons);
  const functionSection = sections.find((s) => s.id === SECTION.function);
  const count = functionSection ? reader(functionSection.payload).u32() : 0;
  const out = sections.map(({ id, payload }) => ({ id, chunks: REWRITES[id]?.(payload) ?? [payload] }));
  const pages = uleb(Math.max(1, Math.ceil((8 * count) / PAGE_BYTES)));
  // One memory (vector length 1) of a fixed size (limits flag 1: a minimum and an equal maximum).
  insertSection(out, SECTION.memory, [Uint8Array.of(1, 1), pages, pages]);
  if (!out.some((s) => s.id === SECTION.export)) {
    insertSection(out, SECTION.export, withMemoryExport(Uint8Array.of(0)));
  }
  const encoded = out.flatMap(({ id, chunks }) => [Uint8Array.of(id), uleb(byteLength(chunks)), ...chunks]);
  return { binary: Buffer.concat([HEADER, ...encoded]), functions: functionNames(sections, count) };
}

/** The sections in order, as { id, payload }; a custom section also carries its `name`. */
function readSections(bytes) {
  if (HEADER.some((b, i) => bytes[i] !== b)) throw new Error("census: not a WebAssembly module (version 1)");
  const sections = [];
  const r = reader(bytes, HEADER.length);
  while (r.pos < bytes.length) {
    const id = r.byte();
    const size = r.u32();
    const payload = bytes.subarray(r.pos, r.pos + size);
    r.pos += size;
    sections.push(id === SECTION.custom ? { id, payload, name: reader(payload).name() } : { id, payload });
  }
  return sections;
}

/** The code section with the counter prefix after each body's local declarations. */
function instrumentCode(payload) {
  const r = reader(payload);
  const count = r.u32();
  const chunks = [uleb(count)];
  for (let index = 0; index < count; index++) {
    const size = r.u32();
    const start = r.pos;
    for (let groups = r.u32(); groups > 0; groups--) {
      r.u32();
      skipValueType(r, index);
    }
    const prefix = counterPrefix(index);
    const locals = payload.subarray(start, r.pos);
    chunks.push(uleb(size + prefix.length), locals, prefix, payload.subarray(r.pos, start + size));
    r.pos = start + size;
  }
  return chunks;
}

// i32.const 0, i32.const 0, i64.load offset=8i, i64.const 1, i64.add, i64.store offset=8i (both 8-aligned).
function counterPrefix(index) {
  const offset = uleb(8 * index);
  return Uint8Array.of(0x41, 0, 0x41, 0, 0x29, 3, ...offset, 0x42, 1, 0x7c, 0x37, 3, ...offset);
}

const isNumberType = (code) => code >= 0x7b && code <= 0x7f; // v128, f64, f32, i64, i32
const isAbstractHeapType = (code) => code >= 0x69 && code <= 0x74; // exn ... noexn; alone, (ref null <it>)

/** Skips a local's value type: a number type, a shorthand, or ref / ref null with an s33 heap type. */
function skipValueType(r, index) {
  const code = r.byte();
  if (isNumberType(code) || isAbstractHeapType(code)) return;
  if ((code === REF || code === REF_NULL) && skipHeapType(r)) return;
  throw refusal([`function ${index} declares a local of a type it cannot decode (code 0x${code.toString(16)})`]);
}

/** Skips an s33 heap type; true when it was an abstract heap type or a type index (non-negative). */
function skipHeapType(r) {
  let b = r.byte();
  if (isAbstractHeapType(b)) return true;
  while (b & 0x80) b = r.byte();
  return (b & 0x40) === 0;
}

/** The export section with `__census_memory` appended. */
function withMemoryExport(payload) {
  const r = reader(payload);
  const count = r.u32();
  return [uleb(count + 1), payload.subarray(r.pos), MEMORY_EXPORT_ENTRY];
}

function exportNames(payload) {
  const r = reader(payload);
  const names = [];
  for (let n = r.u32(); n > 0; n--) {
    names.push(r.name());
    r.byte();
    r.u32();
  }
  return names;
}

/** True when a data section holds an active segment (flags 0 or 2); passive ones (flags 1) are skipped. */
function hasActiveSegment(payload) {
  const r = reader(payload);
  for (let n = r.u32(); n > 0; n--) {
    if (r.u32() !== 1) return true;
    r.pos += r.u32();
  }
  return false;
}

/** Every function's index and its name from the name section's function names (subsection 1). */
function functionNames(sections, count) {
  const functions = Array.from({ length: count }, (_, index) => ({ index, name: "" }));
  const section = sections.find((s) => s.id === SECTION.custom && s.name === "name");
  if (section === undefined) return functions;
  const r = reader(section.payload);
  r.name();
  while (r.pos < section.payload.length) {
    const subsection = r.byte();
    const size = r.u32();
    const end = r.pos + size;
    if (subsection === 1) {
      for (let n = r.u32(); n > 0; n--) {
        const index = r.u32();
        functions[index].name = r.name();
      }
    }
    r.pos = end;
  }
  return functions;
}

/** Inserts a new section after the last section the binary format orders before it. */
function insertSection(out, id, chunks) {
  const before = ORDER.slice(0, ORDER.indexOf(id));
  out.splice(out.findLastIndex((s) => before.includes(s.id)) + 1, 0, { id, chunks });
}

/** A cursor over `bytes` reading bytes, unsigned LEB128 integers and names. */
function reader(bytes, pos = 0) {
  const r = {
    pos,
    byte: () => bytes[r.pos++],
    u32() {
      let value = 0;
      for (let shift = 0; ; shift += 7) {
        const b = bytes[r.pos++];
        value += (b & 0x7f) * 2 ** shift;
        if ((b & 0x80) === 0) return value;
      }
    },
    name() {
      const length = r.u32();
      r.pos += length;
      return utf8.decode(bytes.subarray(r.pos - length, r.pos));
    },
  };
  return r;
}

function uleb(value) {
  const out = [];
  for (; value >= 0x80; value = Math.floor(value / 0x80)) out.push((value % 0x80) | 0x80);
  out.push(value);
  return Uint8Array.from(out);
}

const byteLength = (chunks) => chunks.reduce((n, chunk) => n + chunk.length, 0);
