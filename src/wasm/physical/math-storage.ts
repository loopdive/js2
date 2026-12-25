// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The module state of the Math library and its accessors, with an f64-only ABI so a pure-f64 leaf function can call
// them. A module that emits an accessor owns the array type and the globals the accessor uses.
import type { ValType } from "../model/instructions.js";
import type { GlobalDef } from "../model/module-records.js";
import type { NeutralFunction, NeutralInstr, PlainInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "./module-reservations.js";

/** One global: a scalar, a zeroed working array of `slots` doubles, or a constant array. Its name identifies it. */
export type MathGlobal = { readonly name: string } & (
  | { readonly kind: "scalar" }
  | { readonly kind: "scratch"; readonly slots: number }
  | { readonly kind: "table"; readonly values: readonly number[] }
);

/** The physical indices the accessors address. */
export interface MathStorage {
  readonly arrayType: number;
  readonly globals: ReadonlyMap<MathGlobal, number>;
}

/** The definition of `global` in a module whose f64 array type is `arrayType`. */
export function buildMathGlobal(global: MathGlobal, arrayType: number): GlobalDef<NeutralInstr> {
  const { name } = global;
  const array: ValType = { kind: "ref_null", typeIdx: arrayType };
  switch (global.kind) {
    case "scalar":
      return { name, type: { kind: "f64" }, mutable: true, init: [{ op: "f64.const", value: 0 }] };
    case "scratch":
      return {
        name,
        type: array,
        mutable: false,
        init: [
          { op: "i32.const", value: global.slots },
          { op: "sequence.new_default", type: arrayType },
        ],
      };
    case "table":
      return {
        name,
        type: array,
        mutable: false,
        init: [
          ...global.values.map((value): PlainInstr => ({ op: "f64.const", value })),
          { op: "sequence.new_fixed", type: arrayType, length: global.values.length },
        ],
      };
  }
}

/** Reserves the storage in a Prepared module: its array type, and each global beside the initializer it takes. */
export function reserveMathStorage(tx: PhysicalModuleReservations, globals: readonly MathGlobal[]) {
  const arrayType = tx.reserveType(
    "physical:math:array",
    { kind: "array", name: "__math_array", element: { kind: "f64" }, mutable: true },
    "program",
  );
  const reserved = globals.map((global) => {
    const { name, type, mutable, init } = buildMathGlobal(global, arrayType.typeIndex);
    return { global, token: tx.reserveGlobal(`physical:math:${name}`, name, type, mutable, "program"), init };
  });
  return { arrayType, reserved };
}
export type MathStorageReservations = ReturnType<typeof reserveMathStorage>;

/** Fills the reserved globals; answers the indices the accessor bodies address. */
export function fillMathStorage(
  tx: PhysicalModuleReservations,
  { arrayType, reserved }: MathStorageReservations,
): MathStorage {
  const globals = new Map(
    reserved.map(({ global, token, init }) => {
      tx.fillGlobal(token, init);
      return [global, tx.physicalIndex(token)] as const;
    }),
  );
  return { arrayType: tx.physicalIndex(arrayType), globals };
}

const elementOf = (array: number): NeutralInstr[] => [
  { op: "global.get", index: array },
  { op: "local.get", index: 0 },
  { op: "i32.trunc_sat_f64_s" },
];

/** `() ->` the scalar global `index`. */
export function buildMathScalarGetBody(index: number): NeutralFunction {
  return { locals: [], body: [{ op: "global.get", index }] };
}

/** `(head, tail) -> head`, storing both. */
export function buildMathPairSetBody(head: number, tail: number): NeutralFunction {
  return {
    locals: [],
    body: [
      { op: "local.get", index: 1 },
      { op: "global.set", index: tail },
      { op: "local.get", index: 0 },
      { op: "global.set", index: head },
      { op: "local.get", index: 0 },
    ],
  };
}

/** `(i) ->` element `i` of the array in the global `array`. */
export function buildMathElementGetBody(array: number, arrayType: number): NeutralFunction {
  return { locals: [], body: [...elementOf(array), { op: "sequence.get", type: arrayType }] };
}

/** `(i, v) -> v`, storing `v` as element `i` of the array in the global `array`. */
export function buildMathElementSetBody(array: number, arrayType: number): NeutralFunction {
  return {
    locals: [],
    body: [
      ...elementOf(array),
      { op: "local.get", index: 1 },
      { op: "sequence.set", type: arrayType },
      { op: "local.get", index: 1 },
    ],
  };
}
