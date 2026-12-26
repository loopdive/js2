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

export const SOURCE_TEXT_SLOT = { name: "[[SourceText]]", type: { kind: "externref" }, mutable: true } as const;

/**
 * The final subtypes of the extensible ordinary carrier with one internal slot after its fields: (#8327) the bag of a
 * source function that keeps its text, the ASCII method bag, (#8167) a derived constructor's bag, Date's time value.
 * A cast sees their structure alone, also after `internalGcCarriers` has turned externref into anyref. So the text's
 * slot is mutable, though nothing writes it: no other carrier has that layout. The method's and the constructor's bag
 * do share theirs, which is a defect (#8842), but not where the realm keeps texts: (#8368) the constructor's then has the
 * text's slot too.
 */
const ORDINARY_SLOT_SUBTYPES = {
  "source-function-bag": {
    name: "$SourceFunctionBag",
    slot: SOURCE_TEXT_SLOT,
  },
  "ascii-method-bag": {
    name: "$AsciiMethodBag",
    slot: { name: "[[AsciiMethodIdentity]]", type: { kind: "externref" }, mutable: false },
  },
  "derived-constructor-bag": {
    name: "$DerivedConstructorBag",
    slot: { name: "[[Prototype]]", type: { kind: "externref" }, mutable: false },
  },
  "proxy-link": {
    name: "$ProxyLink",
    slot: { name: "[[LinkedProxy]]", type: { kind: "eqref" }, mutable: false },
  },
  date: {
    name: "$RealmDate",
    slot: { name: "[[DateValue]]", type: { kind: "i64" }, mutable: true },
  },
} as const;

export function reserveOrdinarySlotSubtype(
  tx: PhysicalModuleReservations,
  key: string,
  object: TypeReservation,
  kind: keyof typeof ORDINARY_SLOT_SUBTYPES,
  more: readonly (typeof SOURCE_TEXT_SLOT)[] = [],
): TypeReservation {
  const { name, slot } = ORDINARY_SLOT_SUBTYPES[kind];
  return reserveSlotCarrier(tx, `${key}:${kind}`, name, object, [slot, ...more]);
}
