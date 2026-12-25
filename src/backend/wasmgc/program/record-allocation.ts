// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { i32Const as n, localGet as get, objectNull, recordGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { emptyOptionalFields } from "../../../runtime/wasmgc/values/ordinary-object-storage-bodies.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { MIN_PROTOTYPE_SIZE, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

/** The fields every kind of object starts with: the prototype in this local, no table, and `count` properties. */
export const objectHeader = (
  d: Pick<NativeReceiverSlots, "object" | "propMap">,
  prototype: number,
  fields: number,
  count = 0,
): NeutralInstr[] => [
  get(prototype),
  { op: "object.as", type: d.object },
  objectNull(d.propMap),
  n(count),
  n(0),
  n(0),
  n(count),
  ...emptyOptionalFields(fields),
];

export interface OrdinaryAllocation {
  /** What the operation does before it allocates. */
  readonly prefix: readonly NeutralInstr[];
  /** Allocate `row` instead of the ordinary object, unless the prototype in this local has a receiver layout. */
  readonly choose: (prototype: number, row: readonly NeutralInstr[]) => NeutralInstr[];
  /** Allocate the ordinary object. */
  readonly plain: readonly NeutralInstr[];
}

/**
 * The source operation receives the evaluated constructor prototype. Only this exact ordinary allocation is specialized.
 * Default, null, exotic and internal factories are separate.
 */
export function ordinaryAllocation(
  fn: WasmFunction<NeutralInstr>,
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: Pick<NativeReceiverSlots, "object" | "createWithPrototype">,
): OrdinaryAllocation | undefined {
  const [base, cast, create] = fn.body.slice(-3);
  if (
    base?.op !== "local.get" ||
    base.index !== 0 ||
    cast?.op !== "object.as" ||
    cast.nullable ||
    cast.type !== d.object ||
    create?.op !== "call" ||
    physicalFunctionIndex(mod, create.funcIdx) !== d.createWithPrototype
  )
    return;
  return {
    prefix: fn.body.slice(0, -3),
    plain: [base, cast, create],
    choose: (prototype, row) => [
      get(prototype),
      cast,
      recordGet(d.object, O.count),
      n(MIN_PROTOTYPE_SIZE),
      { op: "i32.lt_u" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "anyref" } },
        then: [...row],
        else: [get(prototype), cast, create],
      },
    ],
  };
}
