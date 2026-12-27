// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9977) How the operands of an instruction are written and what they must lie in, by their kind.

import { operandsOf, type OperandKind } from "../wasm/model/instruction-operands.js";
import { opName } from "../wasm/physical/operation-numbers.js";
import type { WasmEncoder } from "./encoder.js";
import { fIdx, gIdx, heapTypeImmediate, indexImmediate } from "./index-resolution.js";
import { valCtx, vHeapType, vIdx, vSignature, vStructField } from "./index-validation.js";
import { type Opcode, OPCODES, writeCode } from "./opcode-tables.js";
import { RELOC } from "./opcodes.js";

/** Writes an operand of `op`, whose first operand is `first`. */
type Write<Value> = (value: Value, enc: WasmEncoder, op: string, first: unknown) => void;
const kind = <Value>(write: Write<Value>) => write;

const KINDS = {
  /** An unsigned number that names nothing: a length, an offset. */
  plain: kind<number>((value, enc) => enc.u32(value)),
  label: kind<number>((depth, enc) => enc.u32(depth)),
  lane: kind<number>((index, enc) => enc.byte(index)),
  local: kind<number>((index, enc, op) => {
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
  field: kind<number>((index, enc, op, type) => {
    if (valCtx) vStructField(type as number, index, op);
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
} satisfies Record<OperandKind, unknown>;

/** How an operation of Wasm is written. */
interface Encoding {
  readonly op: string;
  readonly code: Opcode;
  readonly operands: readonly { readonly field: string; readonly write: Write<unknown> }[];
}
/** By `opNumber`. */
const encodings: Encoding[] = [];

export const encodingOf = (number: number): Encoding => (encodings[number] ??= makeEncoding(opName(number)));

function makeEncoding(op: string): Encoding {
  const code = OPCODES.get(op);
  // An op that the table does not list is a codegen bug (#1939: fail loud, never skip).
  if (code === undefined) throw new Error(`encodeInstr: unknown op "${op ?? "<no op>"}"`);
  return {
    op,
    code,
    operands: operandsOf(op).map(({ field, kind }) => ({ field, write: KINDS[kind] as Write<unknown> })),
  };
}

/** Writes the tag of a catch clause. */
export const writeTag = (index: number, enc: WasmEncoder): void => KINDS.tag(index, enc, "catch", index);

/** Writes an instruction without nested code: its operation, and the values of its operands. */
export function writeOperation({ op, code, operands }: Encoding, valueAt: (at: number) => unknown, enc: WasmEncoder) {
  writeCode(enc, code);
  if (!operands.length) return;
  const first = valueAt(0);
  operands[0]!.write(first, enc, op, first);
  for (let at = 1; at < operands.length; at++) operands[at]!.write(valueAt(at), enc, op, first);
}
