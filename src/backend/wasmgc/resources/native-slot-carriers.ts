// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8480) The carriers of the realm's exotic objects: final subtypes of the ordinary object whose private slots follow
 * its fields. How many fields the ordinary object has is the program's choice, so a slot's index is the ordinary field
 * count ({@link firstSlot}) plus the slot's own offset, never a constant.
 */
import { OPTIONAL_OBJECT_FIELD, type OptionalObjectField } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";

function ordinaryFields(object: TypeReservation): StructTypeDef["fields"] {
  if (object.object.kind !== "struct") throw new Error("native slot carriers: the ordinary carrier is not a struct");
  return object.object.fields;
}

/** The field index of the first private slot of every subtype of the ordinary carrier `object`. */
export const firstSlot = (object: TypeReservation): number => ordinaryFields(object).length;

/** The index of the optional field `field` of the ordinary carrier `object`, which has it. */
export function optionalFieldIndex(object: TypeReservation, field: OptionalObjectField): number {
  const index = ordinaryFields(object).findIndex(({ name }) => name === OPTIONAL_OBJECT_FIELD[field]);
  if (index < 0) throw new Error(`native slot carriers: the ordinary object has no ${field}`);
  return index;
}

/** Reserves the final subtype `name` of the extensible ordinary carrier `object` that holds `slots` after its fields. */
export function reserveSlotCarrier(
  tx: PhysicalModuleReservations,
  key: string,
  name: string,
  object: TypeReservation,
  slots: StructTypeDef["fields"],
): TypeReservation {
  const fields = ordinaryFields(object);
  if ((object.object as StructTypeDef).final !== false)
    throw new Error(`native slot carriers: ${name} needs the extensible ordinary carrier`);
  return tx.reserveType(key, {
    kind: "struct",
    name,
    final: true,
    superTypeIdx: object.typeIndex,
    fields: [...fields, ...slots],
  });
}
