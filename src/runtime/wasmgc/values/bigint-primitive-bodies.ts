// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../../wasm/model/instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";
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

export function buildTypeofBigIntBody(bigIntStructIdx: number): Instr[] {
  return buildExternRefTestBody(bigIntStructIdx);
}
