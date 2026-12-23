// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../../wasm/model/instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { buildExternRefTestBody } from "./primitive-layouts.js";

/** Existing signed-i64 carrier only; not arbitrary-precision BigInt or ToBigInt. */
export function buildBigIntPrimitiveType(): StructTypeDef {
  return {
    kind: "struct",
    name: "$BigInt",
    fields: [{ name: "value", type: { kind: "i64", bigint: true }, mutable: false }],
  };
}

export function buildBoxBigIntBody(bigIntStructIdx: number): Instr[] {
  return boxBigIntInstrs(bigIntStructIdx, 0);
}

/** The narrow carrier of the i64 in `local`, as `externref`. */
export function boxBigIntInstrs(bigIntStructIdx: number, local: number): Instr[] {
  return [
    { op: "local.get", index: local },
    { op: "struct.new", typeIdx: bigIntStructIdx },
    { op: "extern.convert_any" },
  ];
}

/**
 * (#8653) The canonical carrier of the i64 in `local` read as unsigned, as `externref`: the narrow one below 2^63, else
 * the wide one of its two limbs.
 */
export function boxUnsignedBigIntInstrs(types: BigIntCarrierTypes, local: number): Instr[] {
  const bits: Instr = { op: "local.get", index: local };
  return [
    bits,
    { op: "i64.const", value: 0n },
    { op: "i64.ge_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: boxBigIntInstrs(types.narrow, local),
      else: [
        bits,
        { op: "i32.const", value: 1 },
        bits,
        { op: "i32.wrap_i64" },
        bits,
        { op: "i64.const", value: 32n },
        { op: "i64.shr_u" },
        { op: "i32.wrap_i64" },
        { op: "array.new_fixed", typeIdx: types.limbs, length: 2 },
        { op: "struct.new", typeIdx: types.wide },
        { op: "extern.convert_any" },
      ],
    },
  ];
}

export function buildTypeofBigIntBody(bigIntStructIdx: number): Instr[] {
  return buildExternRefTestBody(bigIntStructIdx);
}
