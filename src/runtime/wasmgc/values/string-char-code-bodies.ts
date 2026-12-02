// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import type { NativeStringLayout } from "./string-layouts.js";

/** Convert the f64 on the stack to a UTF-16 code unit. Use a scratch f64 local for the truncated input. */
export function toUint16Body(scratch: number): Instr[] {
  // Reduction modulo 2^16 precedes conversion to i32. NaN and infinity reduce to NaN, which trunc_sat maps to zero.
  return [
    { op: "f64.trunc" },
    { op: "local.tee", index: scratch },
    { op: "local.get", index: scratch },
    { op: "f64.const", value: 65536 },
    { op: "f64.div" },
    { op: "f64.floor" },
    { op: "f64.const", value: 65536 },
    { op: "f64.mul" },
    { op: "f64.sub" },
    { op: "i32.trunc_sat_f64_s" },
  ];
}

/** Create a flat string from the low 16 bits of an i32 parameter. Lone surrogate code units are preserved. */
export function stringFromCharCodeBody(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">,
): Instr[] {
  return [
    { op: "i32.const", value: 1 },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: 0 },
    { op: "i32.const", value: 0xffff },
    { op: "i32.and" },
    { op: "array.new_fixed", typeIdx: layout.nativeStrDataTypeIdx, length: 1 },
    { op: "struct.new", typeIdx: layout.nativeStrTypeIdx },
  ];
}

type FlatStringLayout = Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;

/** Allocate the unpublished flat string at its final length. */
export function buildStringBuffer(layout: FlatStringLayout): { locals: LocalDef[]; body: Instr[] } {
  return {
    locals: [{ name: "length", type: { kind: "i32" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "i32.trunc_sat_f64_s" },
      { op: "local.tee", index: 1 },
      { op: "i32.const", value: 0 },
      { op: "local.get", index: 1 },
      { op: "array.new_default", typeIdx: layout.nativeStrDataTypeIdx },
      { op: "struct.new", typeIdx: layout.nativeStrTypeIdx },
      { op: "extern.convert_any" },
    ],
  };
}

/** Store ToUint16(number) using an index into that unpublished string. */
export function buildStringBufferPut(layout: FlatStringLayout): { locals: LocalDef[]; body: Instr[] } {
  return {
    locals: [{ name: "truncated", type: { kind: "f64" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: layout.nativeStrTypeIdx },
      { op: "struct.get", typeIdx: layout.nativeStrTypeIdx, fieldIdx: 2 },
      { op: "local.get", index: 1 },
      { op: "i32.trunc_sat_f64_s" },
      { op: "local.get", index: 2 },
      ...toUint16Body(3),
      { op: "array.set", typeIdx: layout.nativeStrDataTypeIdx },
    ],
  };
}
