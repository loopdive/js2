// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// WASI pthread reactors instantiate the same module once per worker. Only the parent owns a fresh memory.

import { WasmEncoder } from "../emit/encoder.js";
import { OP, SECTION } from "../emit/opcodes.js";
import { readSections, type WasmSection } from "../emit/wasm-sections.js";
import { ByteReader } from "./byte-reader.js";

export const PAGE = 65536;
const SNAPSHOT = "js2.shared-snapshot";

export interface SharedImport {
  readonly shared: true;
  readonly previous: { start: number; guard: number } | undefined;
  readonly initial: number;
  readonly maximum: number;
  /** Offset of the minimum in the import section. */
  readonly at: number;
  readonly functions: number;
}

/** A CPython reactor imports functions and, with WASI threads, one shared wasm32 memory. */
export function interpreterMemory(module: Uint8Array): SharedImport | undefined {
  const sections = readSections(module, "Python interpreter");
  const section = sections.find(({ id }) => id === SECTION.import);
  if (!section) return;
  const r = new ByteReader(section.content);
  const count = r.u32();
  let memory: SharedImport | undefined;
  for (let i = 0; i < count; ++i) {
    const from = r.name();
    const name = r.name();
    const kind = r.byte();
    if (kind === 0) r.u32();
    else if (kind === 2 && !memory && from === "env" && name === "memory" && r.u32() === 3)
      memory = {
        shared: true,
        previous: previous(sections),
        at: r.pos,
        initial: r.u32(),
        maximum: r.u32(),
        functions: count - 1,
      };
    else throw new Error(`Unsupported Python interpreter import ${from}.${name}`);
  }
  if (memory && sections.some(({ id, content }) => id === SECTION.memory && new ByteReader(content).u32()))
    throw new Error("Threaded Python requires a single shared memory");
  return memory;
}

/** Only re-saving needs this record. The Wasm start function restores the image without host assistance. */
function previous(sections: WasmSection[]) {
  let found;
  for (const section of sections) {
    if (section.id !== SECTION.custom) continue;
    const r = new ByteReader(section.content);
    if (r.name() !== SNAPSHOT) continue;
    if (found) throw new Error("Duplicate shared snapshot descriptor");
    found = { start: r.u32(), guard: r.u32() };
    if (r.remaining) throw new Error("Invalid shared snapshot descriptor");
  }
  return found;
}

/** Run the SDK start on every instance for its normal TLS setup. The compiler reserves a word in the heap
 * that is zero in fresh memory and one in the image. WASI can spawn workers only after parent startup. */
function startup(start: number, guard: number, segment: number, stack: number, length: number): Uint8Array {
  const code = new WasmEncoder();
  const constant = (n: number) => {
    code.byte(OP.i32_const);
    code.i32(n);
  };
  code.bytes([0, OP.call]);
  code.u32(start);
  constant(guard);
  code.bytes([OP.atomic_prefix, 0x10, 2, 0, OP.i32_eqz, OP.if, 0x40]); // i32.atomic.load
  constant(stack);
  constant(0);
  constant(length);
  code.bytes([OP.misc_prefix, 8]); // memory.init
  code.u32(segment);
  code.bytes([0, OP.end, OP.misc_prefix, 9]); // data.drop on every instance
  code.u32(segment);
  code.byte(OP.end);
  return code.finish();
}

/** Keep the reactor's indices. Only our private tail entry changes when saving a second time. */
function snapshotVector(content: Uint8Array, replace: boolean, kind: "code" | "data") {
  const r = new ByteReader(content);
  const count = r.u32() - Number(replace);
  const first = r.pos;
  const data = kind === "data";
  const entry = () => {
    if (data && r.u32() !== 1) throw new Error("Threaded Python requires passive data segments");
    const length = r.u32();
    const start = r.pos;
    r.pos += length;
    return start;
  };
  if (data || replace) {
    for (let i = 0; i < count; i++) entry();
  } else r.pos = content.length;
  const prefix = content.subarray(first, r.pos);
  const last = replace ? content.subarray(entry()) : undefined;
  if (r.remaining || count < 0) throw new Error("Invalid shared snapshot vector");
  return {
    count,
    last,
    append(out: WasmEncoder, bytes: Uint8Array) {
      out.u32(count + 1);
      out.bytes(prefix);
      if (data) out.byte(1);
      out.u32(bytes.length);
      out.bytes(bytes);
    },
  };
}

function reactorStart(types: ByteReader, shared: SharedImport, entry: number) {
  const { functions, previous } = shared;
  const start = previous?.start ?? entry;
  const next = functions + types.u32() - Number(!!previous);
  if (start < functions || start >= next || (previous && entry !== next)) throw new Error("Invalid WASI reactor start");
  for (let index = functions; index < start; ++index) types.u32();
  return { start, next, type: types.u32() };
}

/** Wrap the SDK start once and keep its signature, including when a package cache is reopened. */
export function sharedSnapshot(
  sections: WasmSection[],
  shared: SharedImport & { guard: number },
  memory: Uint8Array,
  stack: number,
) {
  const get = (kind: number) => {
    const found = sections.find(({ id }) => id === kind);
    if (!found) throw new Error(`Threaded Python reactor lacks Wasm section ${kind}`);
    return found.content;
  };
  const { previous: old, guard } = shared;
  const entry = new ByteReader(get(SECTION.start)).u32();
  const { start, next, type } = reactorStart(new ByteReader(get(SECTION.function)), shared, entry);
  const code = snapshotVector(get(SECTION.code), !!old, "code");
  const data = snapshotVector(get(SECTION.data), !!old, "data");
  if (new ByteReader(get(SECTION.dataCount)).u32() !== data.count + Number(!!old))
    throw new Error("Invalid shared snapshot data count");
  if (guard < stack || guard % 4 || guard + 4 > memory.length) throw new Error("Invalid snapshot guard");
  const words = new Int32Array(memory.buffer, memory.byteOffset, memory.byteLength / 4);
  if (old) {
    const length = shared.initial * PAGE - stack;
    const expected = startup(start, guard, data.count, stack, length);
    if (
      data.last?.length !== length ||
      code.last?.length !== expected.length ||
      expected.some((byte, i) => code.last![i] !== byte) ||
      Atomics.load(words, guard / 4) !== 1
    )
      throw new Error("Invalid shared snapshot descriptor");
  } else Atomics.store(words, guard / 4, 1);
  const image = memory.subarray(stack);
  const init = startup(start, guard, data.count, stack, image.length);
  return {
    write({ id, content }: WasmSection, out: WasmEncoder) {
      if (id === SECTION.import) {
        const r = new ByteReader(content, shared.at);
        r.u32();
        out.bytes(content.subarray(0, shared.at));
        out.u32(memory.length / PAGE);
        return out.bytes(content.subarray(r.pos));
      }
      if (id === SECTION.function && !old) {
        const r = new ByteReader(content);
        out.u32(r.u32() + 1);
        out.bytes(content.subarray(r.pos));
        return out.u32(type);
      }
      if (id === SECTION.start) return out.u32(next);
      if (id === SECTION.dataCount) return out.u32(data.count + 1);
      if (id === SECTION.code) return code.append(out, init);
      if (id === SECTION.data) return data.append(out, image);
      out.bytes(content);
    },
    finish(enc: WasmEncoder) {
      if (old) return;
      enc.section(SECTION.custom, (out) => {
        out.name(SNAPSHOT);
        out.u32(start);
        out.u32(guard);
      });
    },
  };
}
