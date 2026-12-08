// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../src/wasm/model/instructions.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../src/wasm/physical/module-reservations.js";
import { buildErrorConstructorBody } from "../../src/runtime/wasmgc/values/error-bodies.js";

/** The native error struct the production constructor body allocates. */
export const kernelTypeErrorFields = (
  [
    { kind: "i32" },
    { kind: "externref" },
    { kind: "externref" },
    { kind: "externref" },
    { kind: "i32" },
    { kind: "externref" },
  ] as const
).map((type, index) => ({ name: "field" + index, type, mutable: true }));

/** A kernel string: an i32 array of char codes, as an externref. */
export function kernelText(stringArray: TypeReservation, value: string): Instr[] {
  return [
    ...Array.from(value, (c): Instr => ({ op: "i32.const", value: c.charCodeAt(0) })),
    { op: "array.new_fixed", typeIdx: stringArray.typeIndex, length: value.length },
    { op: "extern.convert_any" },
  ];
}

/** Fills `construct (externref) → externref` and `isTypeError (externref) → i32`; the caller reserves both. */
export function fillKernelTypeError(
  tx: PhysicalModuleReservations,
  d: {
    error: TypeReservation;
    errorName: GlobalReservation;
    construct: FunctionReservation;
    isTypeError: FunctionReservation;
  },
): void {
  tx.fillFunction(d.construct, {
    locals: [],
    body: buildErrorConstructorBody(d.error.typeIndex, 1, 1, {
      kind: "global",
      index: tx.physicalIndex(d.errorName),
      representation: "externref",
    }),
  });
  tx.fillFunction(d.isTypeError, {
    locals: [],
    body: [{ op: "local.get", index: 0 }, { op: "any.convert_extern" }, { op: "ref.test", typeIdx: d.error.typeIndex }],
  });
}
