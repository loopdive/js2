// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9977) What stands behind the opcode of an instruction, per operation: which fields, in the order of the bytes, and
// what kind each one is. The kind settles how a number is written and what it must lie in, and it tells a join of modules
// which numbers name something of the module.

import type { FieldOf, Instr, SOURCE_POS } from "./instructions.js";

/** `plain` is an unsigned number that names nothing, `signature` the type of a function, `heapType` a type or, below
 * zero, an abstract one. */
export type OperandKind =
  | "plain"
  | "label"
  | "lane"
  | "local"
  | "function"
  | "global"
  | "type"
  | "signature"
  | "heapType"
  | "field"
  | "table"
  | "tag"
  | "data"
  | "i32"
  | "i64"
  | "f32"
  | "f64"
  | "v128";

/** Instructions that the encoder spells out: they hold nested code or a list of numbers, or end in a fixed byte. */
const STRUCTURED = {
  block: true,
  loop: true,
  if: true,
  try: true,
  try_table: true,
  br_table: true,
  "i8x16.shuffle": true,
  "memory.init": true,
};
export type StructuredOp = keyof typeof STRUCTURED;
export const isStructured = (op: string): op is StructuredOp => op in STRUCTURED;

/** The ops whose instruction carries nothing but the op: only these may be missing below. */
type BareOp = {
  [K in Instr["op"]]: Exclude<keyof Extract<Instr, { op: K }>, "op" | typeof SOURCE_POS> extends never ? K : never;
}[Instr["op"]];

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
  readonly [Op in Exclude<Instr["op"], BareOp | StructuredOp>]: readonly (readonly [FieldOf<Op>, OperandKind])[];
};

/** The fields that an entry above leaves out: none, or this does not compile. */
type Forgotten = {
  [Op in keyof typeof OPERANDS]: Exclude<FieldOf<Op>, (typeof OPERANDS)[Op][number][0]>;
}[keyof typeof OPERANDS];
true satisfies [Forgotten] extends [never] ? true : Forgotten;

export interface Operand {
  readonly field: string;
  readonly kind: OperandKind;
}
const NONE: readonly Operand[] = [];
const operands = new Map<string, readonly Operand[]>(
  Object.entries(OPERANDS).map(([op, fields]) => [op, fields.map(([field, kind]) => ({ field, kind }))]),
);
/** The operands of an operation that is not structured. */
export const operandsOf = (op: string): readonly Operand[] => operands.get(op) ?? NONE;
