// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9977) What stands behind the opcode of an instruction, per operation: which fields, in the order of the bytes, and
// what kind each one is. The kind settles how a number is written and what it must lie in, and it tells a join of modules
// which numbers name something of the module.

import type { FieldOf, Instr } from "../wasm/model/instructions.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import { GC_FORMS, gcInstruction } from "../wasm/physical/neutral-to-gc.js";
import type { WasmEncoder } from "./encoder.js";
import { fIdx, gIdx, heapTypeImmediate, indexImmediate } from "./index-resolution.js";
import { valCtx, vHeapType, vIdx, vSignature, vStructField } from "./index-validation.js";
import { type BareOp, type Opcode, OPCODES, type StructuredOp, writeCode } from "./opcode-tables.js";
import { RELOC } from "./opcodes.js";

/** Writes an operand of `instr`. */
type Write<Value> = (value: Value, enc: WasmEncoder, instr: LoweredInstr) => void;
const kind = <Value>(write: Write<Value>) => write;

const KINDS = {
  /** An unsigned number that names nothing: a length, an offset. */
  plain: kind<number>((value, enc) => enc.u32(value)),
  label: kind<number>((depth, enc) => enc.u32(depth)),
  lane: kind<number>((index, enc) => enc.byte(index)),
  local: kind<number>((index, enc, { op }) => {
    // (#4134) name the opcode: a local breach needs the SITE, not just the frame.
    if (valCtx && valCtx.maxLocals >= 0) vIdx(`local (${op})`, index, valCtx.maxLocals);
    enc.u32(index);
  }),
  function: kind<number>((handle, enc) => {
    const index = fIdx(handle);
    if (valCtx) vIdx("function", index, valCtx.numFuncs);
    indexImmediate(enc, RELOC.R_WASM_FUNCTION_INDEX_LEB, index);
  }),
  global: kind<number>((handle, enc) => {
    const index = gIdx(handle);
    if (valCtx) vIdx("global", index, valCtx.numGlobals);
    indexImmediate(enc, RELOC.R_WASM_GLOBAL_INDEX_LEB, index);
  }),
  type: kind<number>((index, enc) => {
    if (valCtx) vIdx("type", index, valCtx.numTypes);
    indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, index);
  }),
  /** The type of a function. */
  signature: kind<number>((index, enc) => {
    if (valCtx) vSignature(index);
    indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, index);
  }),
  /** Signed: a negative number is an abstract type. */
  heapType: kind<number>((index, enc) => {
    if (valCtx) vHeapType(index);
    heapTypeImmediate(enc, index);
  }),
  field: kind<number>((index, enc, instr) => {
    const type = "typeIdx" in instr ? instr.typeIdx : "type" in instr ? instr.type : undefined;
    if (valCtx && type !== undefined) vStructField(type, index, instr.op);
    enc.u32(index);
  }),
  table: kind<number>((index, enc) => {
    if (valCtx) vIdx("table", index, valCtx.numTables);
    enc.u32(index);
  }),
  tag: kind<number>((index, enc) => {
    if (valCtx) vIdx("exception tag", index, valCtx.numTags);
    indexImmediate(enc, RELOC.R_WASM_TAG_INDEX_LEB, index);
  }),
  data: kind<number>((index, enc) => enc.u32(index)),
  i32: kind<number>((value, enc) => enc.i32(value)),
  i64: kind<bigint>((value, enc) => enc.i64(value)),
  f32: kind<number>((value, enc) => enc.f32(value)),
  f64: kind<number>((value, enc) => enc.f64(value)),
  v128: kind<Uint8Array>((bytes, enc) => enc.v128(bytes)),
};
type Kind = keyof typeof KINDS;

const memory = [
  ["align", "plain"],
  ["offset", "plain"],
] as const;
const ofType = [["typeIdx", "type"]] as const;
const ofHeapType = [["typeIdx", "heapType"]] as const;
const ofLane = [["lane", "lane"]] as const;
const toLabel = [["depth", "label"]] as const;
const ofField = [
  ["typeIdx", "type"],
  ["fieldIdx", "field"],
] as const;
const ofTable = [
  ["typeIdx", "signature"],
  ["tableIdx", "table"],
] as const;

const OPERANDS = {
  // `properTail` marks the instruction for the tail-call pass (#8731); it is not an operand.
  return: [],
  br: toLabel,
  br_if: toLabel,
  br_on_non_null: toLabel,
  rethrow: toLabel,
  call: [["funcIdx", "function"]],
  return_call: [["funcIdx", "function"]],
  "ref.func": [["funcIdx", "function"]],
  call_indirect: ofTable,
  return_call_indirect: ofTable,
  call_ref: [["typeIdx", "signature"]],
  return_call_ref: [["typeIdx", "signature"]],
  "local.get": [["index", "local"]],
  "local.set": [["index", "local"]],
  "local.tee": [["index", "local"]],
  "global.get": [["index", "global"]],
  "global.set": [["index", "global"]],
  "i32.const": [["value", "i32"]],
  "i64.const": [["value", "i64"]],
  "f32.const": [["value", "f32"]],
  "f64.const": [["value", "f64"]],
  "v128.const": [["bytes", "v128"]],
  "ref.null": ofHeapType,
  "ref.cast": ofHeapType,
  "ref.cast_null": ofHeapType,
  "ref.test": ofHeapType,
  "struct.new": ofType,
  "struct.get": ofField,
  "struct.set": ofField,
  "array.new": ofType,
  "array.new_default": ofType,
  "array.new_fixed": [
    ["typeIdx", "type"],
    ["length", "plain"],
  ],
  "array.new_data": [
    ["typeIdx", "type"],
    ["dataIdx", "data"],
  ],
  "array.get": ofType,
  "array.get_s": ofType,
  "array.get_u": ofType,
  "array.set": ofType,
  "array.fill": ofType,
  "array.copy": [
    ["dstTypeIdx", "type"],
    ["srcTypeIdx", "type"],
  ],
  throw: [["tagIdx", "tag"]],
  "data.drop": [["dataIdx", "data"]],
  "i32.load": memory,
  "i32.load8_u": memory,
  "i32.load8_s": memory,
  "i32.load16_s": memory,
  "i32.load16_u": memory,
  "i32.store": memory,
  "i64.load": memory,
  "i64.store": memory,
  "i32.store8": memory,
  "i32.store16": memory,
  "f64.load": memory,
  "f64.store": memory,
  "f32.load": memory,
  "f32.store": memory,
  "i32.atomic.load": memory,
  "i64.atomic.load": memory,
  "i32.atomic.store": memory,
  "i64.atomic.store": memory,
  "i32.atomic.rmw.add": memory,
  "i32.atomic.rmw.cmpxchg": memory,
  "i64.atomic.rmw.cmpxchg": memory,
  "i32.atomic.load8_u": memory,
  "i32.atomic.load16_u": memory,
  "i32.atomic.store8": memory,
  "i32.atomic.store16": memory,
  "i32.atomic.rmw8.cmpxchg_u": memory,
  "i32.atomic.rmw16.cmpxchg_u": memory,
  "memory.atomic.notify": memory,
  "memory.atomic.wait32": memory,
  "v128.load": memory,
  "v128.store": memory,
  "v128.load8_splat": memory,
  "v128.load16_splat": memory,
  "v128.load32_splat": memory,
  "v128.load64_splat": memory,
  "v128.load32_zero": memory,
  "v128.load64_zero": memory,
  "i8x16.extract_lane_s": ofLane,
  "i8x16.extract_lane_u": ofLane,
  "i8x16.replace_lane": ofLane,
  "i16x8.extract_lane_s": ofLane,
  "i16x8.extract_lane_u": ofLane,
  "i16x8.replace_lane": ofLane,
  "i32x4.extract_lane": ofLane,
  "i32x4.replace_lane": ofLane,
  "i64x2.extract_lane": ofLane,
  "i64x2.replace_lane": ofLane,
  "f32x4.extract_lane": ofLane,
  "f32x4.replace_lane": ofLane,
  "f64x2.extract_lane": ofLane,
  "f64x2.replace_lane": ofLane,
} as const satisfies {
  readonly [Op in Exclude<Instr["op"], BareOp | StructuredOp>]: readonly (readonly [FieldOf<Op>, Kind])[];
};

/** The fields that an entry above leaves out: none, or this does not compile. */
type Forgotten = {
  [Op in keyof typeof OPERANDS]: Exclude<FieldOf<Op>, (typeof OPERANDS)[Op][number][0]>;
}[keyof typeof OPERANDS];
true satisfies [Forgotten] extends [never] ? true : Forgotten;

interface Encoding {
  readonly code: Opcode;
  readonly operands: readonly { readonly name: string; readonly write: Write<unknown> }[];
}

const operandsOf = new Map<string, readonly (readonly [string, Kind])[]>(Object.entries(OPERANDS));
/** How `op` is written by an instruction that keeps the operand `name` in its field `fieldFor(name)`. */
const encodingOf = (op: string, fieldFor: (name: string) => string): Encoding => ({
  code: OPCODES.get(op)!,
  operands: (operandsOf.get(op) ?? []).map(([name, kind]) => ({
    name: fieldFor(name),
    write: KINDS[kind] as Write<unknown>,
  })),
});
/** (#9986) An object operation has the encoding of its GC form, so code can keep it until here. */
const ENCODINGS = new Map<string, Encoding>([
  ...[...OPCODES.keys()].map((op) => [op, encodingOf(op, (name) => name)] as const),
  ...[...GC_FORMS].map(([op, { op: gc, fields }]) => [op, encodingOf(gc, (name) => fields[name]!)] as const),
]);

/** Writes the tag of a catch clause. */
export const writeTag = (index: number, enc: WasmEncoder, instr: LoweredInstr): void => KINDS.tag(index, enc, instr);

/** Writes an instruction without nested code. An op the table does not list is a codegen bug (#1939: fail loud, never skip). */
export function writeFlatInstr(instr: Exclude<LoweredInstr, { op: StructuredOp }>, enc: WasmEncoder): void {
  const encoding = ENCODINGS.get(instr.op);
  if (!encoding) {
    const gc = gcInstruction(instr);
    if (gc === instr) throw new Error(`encodeInstr: unknown op "${instr.op ?? "<no op>"}"`);
    writeFlatInstr(gc as typeof instr, enc);
    return;
  }
  writeCode(enc, encoding.code);
  const fields = instr as unknown as Record<string, unknown>;
  for (const { name, write } of encoding.operands) write(fields[name], enc, instr);
}
