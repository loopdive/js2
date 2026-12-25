// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The module state of the trigonometric argument reduction and its accessors, with an f64-only ABI so a pure-f64
// leaf function can call them. A module that emits an accessor owns the array type and the globals described here.
import type { ValType } from "../model/instructions.js";
import type { GlobalDef } from "../model/module-records.js";
import type { NeutralFunction, NeutralInstr, PlainInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "./module-reservations.js";

/** The globals, in allocation order: the reduced argument as a head and a tail, the working array, the constants. */
const TRIG_GLOBALS = ["head", "tail", "scratch", "table"] as const;
export type TrigGlobal = (typeof TRIG_GLOBALS)[number];

/** The physical indices the accessors address. */
export type TrigStorage = Readonly<Record<TrigGlobal | "arrayType", number>>;

/** What the arrays hold: the number of scratch slots, and the constants. */
export interface TrigGlobalContents {
  readonly slots: number;
  readonly table: readonly number[];
}

/** One entry per global, made in allocation order. */
export function mapTrigGlobals<T>(make: (role: TrigGlobal) => T): Record<TrigGlobal, T> {
  return Object.fromEntries(TRIG_GLOBALS.map((role) => [role, make(role)])) as Record<TrigGlobal, T>;
}

/** The global of `role` in a module whose f64 array type is `arrayType`. */
export function buildTrigGlobal(
  role: TrigGlobal,
  arrayType: number,
  { slots, table }: TrigGlobalContents,
): GlobalDef<NeutralInstr> {
  const name = `__math_trig_${role}`;
  const array: ValType = { kind: "ref_null", typeIdx: arrayType };
  switch (role) {
    case "head":
    case "tail":
      return { name, type: { kind: "f64" }, mutable: true, init: [{ op: "f64.const", value: 0 }] };
    case "scratch":
      return {
        name,
        type: array,
        mutable: false,
        init: [
          { op: "i32.const", value: slots },
          { op: "sequence.new_default", type: arrayType },
        ],
      };
    case "table":
      return {
        name,
        type: array,
        mutable: false,
        init: [
          ...table.map((value): PlainInstr => ({ op: "f64.const", value })),
          { op: "sequence.new_fixed", type: arrayType, length: table.length },
        ],
      };
  }
}

/** Reserves the storage in a Prepared module: its array type, and each global beside the initializer it takes. */
export function reserveTrigStorage(tx: PhysicalModuleReservations, contents: TrigGlobalContents) {
  const arrayType = tx.reserveType(
    "physical:math-trig:array",
    { kind: "array", name: "__math_trig_array", element: { kind: "f64" }, mutable: true },
    "program",
  );
  const globals = mapTrigGlobals((role) => {
    const { name, type, mutable, init } = buildTrigGlobal(role, arrayType.typeIndex, contents);
    return { token: tx.reserveGlobal(`physical:math-trig:${role}`, name, type, mutable, "program"), init };
  });
  return { arrayType, globals };
}
export type TrigStorageReservations = ReturnType<typeof reserveTrigStorage>;

/** Fills the reserved globals; answers the indices the accessor bodies address. */
export function fillTrigStorage(
  tx: PhysicalModuleReservations,
  { arrayType, globals }: TrigStorageReservations,
): TrigStorage {
  const indices = mapTrigGlobals((role) => {
    const { token, init } = globals[role];
    tx.fillGlobal(token, init);
    return tx.physicalIndex(token);
  });
  return { arrayType: tx.physicalIndex(arrayType), ...indices };
}

const elementOf = (array: number): NeutralInstr[] => [
  { op: "global.get", index: array },
  { op: "local.get", index: 0 },
  { op: "i32.trunc_sat_f64_s" },
];

/** `() ->` the scalar global `index`. */
export function buildTrigScalarGetBody(index: number): NeutralFunction {
  return { locals: [], body: [{ op: "global.get", index }] };
}

/** `(head, tail) -> head`, storing both. */
export function buildTrigRemainderSetBody({ head, tail }: TrigStorage): NeutralFunction {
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
export function buildTrigElementGetBody(array: number, { arrayType }: TrigStorage): NeutralFunction {
  return { locals: [], body: [...elementOf(array), { op: "sequence.get", type: arrayType }] };
}

/** `(i, v) -> v`, storing `v` in scratch slot `i`. */
export function buildTrigScratchSetBody({ scratch, arrayType }: TrigStorage): NeutralFunction {
  return {
    locals: [],
    body: [
      ...elementOf(scratch),
      { op: "local.get", index: 1 },
      { op: "sequence.set", type: arrayType },
      { op: "local.get", index: 1 },
    ],
  };
}
