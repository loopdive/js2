// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Decodes instructions as far as merging and checking modules need: which indices each one names.
 *
 * An opcode that is not listed here throws. A guess would let an index through that nobody mapped or checked.
 */

import type { WasmEncoder } from "../emit/encoder.js";
import { GC as GC_OP, OP } from "../emit/opcodes.js";
import type { ByteReader } from "./byte-reader.js";

export type IndexSpace = "type" | "function" | "table" | "memory" | "global" | "tag" | "element" | "data";

/** The index in the output of what the input calls `index`. */
export type IndexMap = (space: IndexSpace, index: number) => number;

/** `leb`, `f32` and `f64` are copied. A number stands for that many plain bytes. */
export type Immediate =
  | IndexSpace
  | "leb"
  | "address"
  | "block type"
  | "heap type"
  | "value types"
  | "labels"
  | "catches"
  | number;

const NONE: readonly Immediate[] = [];

function ranges(...entries: [first: number, last: number, immediates: readonly Immediate[]][]) {
  const table = new Map<number, readonly Immediate[]>();
  for (const [first, last, immediates] of entries) {
    for (let opcode = first; opcode <= last; opcode++) table.set(opcode, immediates);
  }
  return table;
}

const PLAIN = ranges(
  [OP.unreachable, OP.nop, NONE],
  [OP.block, OP.if, ["block type"]],
  [OP.else, OP.else, NONE],
  [OP.throw, OP.throw, ["tag"]],
  [0x0a, 0x0a, NONE], // throw_ref
  [OP.end, OP.end, NONE],
  [OP.br, OP.br_if, ["leb"]],
  [OP.br_table, OP.br_table, ["labels"]],
  [OP.return, OP.return, NONE],
  [OP.call, OP.call, ["function"]],
  [OP.call_indirect, OP.call_indirect, ["type", "table"]],
  [OP.return_call, OP.return_call, ["function"]],
  [OP.return_call_indirect, OP.return_call_indirect, ["type", "table"]],
  [OP.call_ref, OP.return_call_ref, ["type"]],
  [OP.drop, OP.select, NONE],
  [0x1c, 0x1c, ["value types"]], // select with a type
  [OP.try_table, OP.try_table, ["block type", "catches"]],
  [OP.local_get, OP.local_tee, ["leb"]],
  [OP.global_get, OP.global_set, ["global"]],
  [OP.table_get, OP.table_set, ["table"]],
  [OP.i32_load, 0x3e, ["address"]], // up to i64.store32
  [OP.memory_size, OP.memory_grow, ["memory"]],
  [OP.i32_const, OP.i64_const, ["leb"]],
  [OP.f32_const, OP.f32_const, [4]],
  [OP.f64_const, OP.f64_const, [8]],
  [OP.i32_eqz, 0xc4, NONE], // comparisons, arithmetic, conversions, up to i64.extend32_s
  [OP.ref_null, OP.ref_null, ["heap type"]],
  [OP.ref_is_null, OP.ref_is_null, NONE],
  [OP.ref_func, OP.ref_func, ["function"]],
  [OP.ref_as_non_null, OP.ref_as_non_null, NONE],
);

const MISC = ranges(
  [0, 7, NONE], // saturating conversions
  [8, 8, ["data", "memory"]], // memory.init
  [9, 9, ["data"]], // data.drop
  [10, 10, ["memory", "memory"]], // memory.copy
  [11, 11, ["memory"]], // memory.fill
  [12, 12, ["element", "table"]], // table.init
  [13, 13, ["element"]], // elem.drop
  [14, 14, ["table", "table"]], // table.copy
  [15, 17, ["table"]], // table.grow, table.size, table.fill
);

const SIMD = ranges(
  [0, 11, ["address"]], // loads and v128.store
  [12, 13, [16]], // v128.const, i8x16.shuffle
  [14, 20, NONE], // swizzle and splats
  [21, 34, [1]], // extract and replace a lane
  [35, 83, NONE], // comparisons and bitwise
  [84, 91, ["address", 1]], // load and store a lane
  [92, 93, ["address"]], // v128.load32_zero, v128.load64_zero
  [94, 255, NONE], // arithmetic and conversions
);

export const ATOMIC_FENCE = 0x03;
const ATOMIC = ranges(
  [0, 2, ["address"]], // memory.atomic.notify and wait
  [ATOMIC_FENCE, ATOMIC_FENCE, [1]], // reserved byte, no address
  [16, 78, ["address"]], // loads, stores and what does both
);

const GC = ranges([GC_OP.ref_test, GC_OP.ref_test_null, ["heap type"]]);

/** The opcodes that a number of an instruction follows. */
const PREFIXED: ReadonlyMap<number, typeof PLAIN> = new Map([
  [OP.misc_prefix, MISC],
  [OP.simd_prefix, SIMD],
  [OP.atomic_prefix, ATOMIC],
  [GC_OP.prefix, GC],
]);
export const isPrefix = (opcode: number): boolean => PREFIXED.has(opcode);

/** What follows an opcode; `extended` is the number behind a prefix. */
export function immediatesOf(opcode: number, extended?: number): readonly Immediate[] {
  const table = extended === undefined ? PLAIN : PREFIXED.get(opcode)!;
  const immediates = table.get(extended ?? opcode);
  if (!immediates)
    throw new Error(
      `Unsupported instruction 0x${[opcode, extended ?? []]
        .flat()
        .map((n) => n.toString(16))
        .join(" ")}`,
    );
  return immediates;
}

/** Set in the alignment of an address when an explicit memory index follows. */
export const EXPLICIT_MEMORY = 0x40;

/** Copies one instruction from `source` to `out`, with every index mapped. Returns its opcode. */
export function copyInstruction(source: ByteReader, out: WasmEncoder, map: IndexMap): number {
  const opcode = source.byte();
  out.byte(opcode);
  const extended = isPrefix(opcode) ? source.u32() : undefined;
  if (extended !== undefined) out.u32(extended);
  for (const immediate of immediatesOf(opcode, extended)) copyImmediate(immediate, source, out, map);
  return opcode;
}

/** Copies a constant expression with its `end`. */
export function copyConstantExpression(source: ByteReader, out: WasmEncoder, map: IndexMap): void {
  while (copyInstruction(source, out, map) !== OP.end) {
    // the next instruction
  }
}

/** Copies a function body up to `end`, the offset after its last instruction. */
export function copyBody(source: ByteReader, end: number, out: WasmEncoder, map: IndexMap): void {
  while (source.pos < end) copyInstruction(source, out, map);
  if (source.pos !== end) throw new Error("An instruction reaches past the end of its function");
}

function copyImmediate(immediate: Immediate, source: ByteReader, out: WasmEncoder, map: IndexMap): void {
  if (typeof immediate === "number") {
    out.bytes(source.bytes(immediate));
    return;
  }
  switch (immediate) {
    case "leb":
      out.bytes(source.leb());
      return;
    case "address":
      copyAddress(source, out, map);
      return;
    case "block type":
    case "heap type":
      copyTypeOrIndex(source, out, map);
      return;
    case "value types":
      copyVector(source, out, () => out.byte(source.valueType()));
      return;
    case "labels":
      copyVector(source, out, () => out.bytes(source.leb()));
      out.bytes(source.leb());
      return;
    case "catches":
      copyVector(source, out, () => copyCatch(source, out, map));
      return;
    default:
      out.u32(map(immediate, source.u32()));
  }
}

function copyVector(source: ByteReader, out: WasmEncoder, copyItem: () => void): void {
  const count = source.u32();
  out.u32(count);
  for (let i = 0; i < count; i++) copyItem();
}

/** Alignment, memory and offset. Memory 0 has the short form without an index. */
function copyAddress(source: ByteReader, out: WasmEncoder, map: IndexMap): void {
  const alignment = source.u32();
  const memory = map("memory", alignment & EXPLICIT_MEMORY ? source.u32() : 0);
  if (memory === 0) {
    out.u32(alignment & ~EXPLICIT_MEMORY);
  } else {
    out.u32(alignment | EXPLICIT_MEMORY);
    out.u32(memory);
  }
  out.bytes(source.leb());
}

/** One signed number: a negative one is a built-in type, any other the index of a type. */
function copyTypeOrIndex(source: ByteReader, out: WasmEncoder, map: IndexMap): void {
  const first = source.data[source.pos]!;
  if (first === 0x63 || first === 0x64) throw new Error("Unsupported block type: reference to a declared type");
  const value = source.i32();
  out.i32(value < 0 ? value : map("type", value));
}

function copyCatch(source: ByteReader, out: WasmEncoder, map: IndexMap): void {
  const kind = source.byte();
  out.byte(kind);
  if (kind > 3) throw new Error(`Unsupported catch 0x${kind.toString(16)}`);
  const catchesAll = kind >= 2;
  if (!catchesAll) out.u32(map("tag", source.u32()));
  out.bytes(source.leb());
}
