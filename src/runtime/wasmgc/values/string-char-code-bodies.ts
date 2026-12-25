// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { NativeStringLayout } from "./string-layouts.js";
import { wrapNativeWtf16String } from "./string-literal-bodies.js";

/** Convert the f64 on the stack to a UTF-16 code unit. Use a scratch f64 local for the truncated input. */
export function toUint16Body(scratch: number): NeutralInstr[] {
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
): NeutralInstr[] {
  return [
    { op: "i32.const", value: 1 },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: 0 },
    { op: "i32.const", value: 0xffff },
    { op: "i32.and" },
    { op: "sequence.new_fixed", type: layout.nativeStrDataTypeIdx, length: 1 },
    { op: "record.new", type: layout.nativeStrTypeIdx },
  ];
}

type FlatStringLayout = Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;

/** Allocate the unpublished flat string at its final length. It keeps its hash, as it may become a property's name. */
export function buildStringBuffer(layout: FlatStringLayout & Pick<NativeStringLayout, "hashedStrTypeIdx">): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  return {
    locals: [{ name: "length", type: { kind: "i32" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "i32.trunc_sat_f64_s" },
      { op: "local.tee", index: 1 },
      { op: "i32.const", value: 0 },
      { op: "local.get", index: 1 },
      { op: "sequence.new_default", type: layout.nativeStrDataTypeIdx },
      ...wrapNativeWtf16String(layout, 0),
      { op: "value.from_object" },
    ],
  };
}

/** The array of code units of the flat string that is param 0. */
export const flatStringUnits = ({ nativeStrTypeIdx: type }: FlatStringLayout): NeutralInstr[] => [
  { op: "local.get", index: 0 },
  { op: "value.to_object" },
  { op: "object.as", type },
  { op: "record.get", type, field: 2 },
];

/** Store ToUint16(number) using an index into that unpublished string. */
export function buildStringBufferPut(layout: FlatStringLayout): { locals: LocalDef[]; body: NeutralInstr[] } {
  return {
    locals: [{ name: "truncated", type: { kind: "f64" } }],
    body: [
      ...flatStringUnits(layout),
      { op: "local.get", index: 1 },
      { op: "i32.trunc_sat_f64_s" },
      { op: "local.get", index: 2 },
      ...toUint16Body(3),
      { op: "sequence.set", type: layout.nativeStrDataTypeIdx },
    ],
  };
}
