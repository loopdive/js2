// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  buildOrdinaryObjectCreateBody,
  buildOrdinaryObjectInsertBody,
  scanLivePropertyEntries,
  type OrdinaryObjectCreateResources,
  type OrdinaryObjectInsertResources,
  type OrdinaryObjectGrowResources,
} from "./ordinary-object-storage-bodies.js";
import { findVacantPropertySlot, startObjectPropertyProbe } from "./object-key-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING } from "./ordinary-object-descriptor-common.js";

/** The supplied prototype has already been checked against the issued ordinary layout. */
export function buildOrdinaryObjectCreateDefinition(
  d: OrdinaryObjectCreateResources,
  prototype: "default" | "null" | "argument",
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const body = buildOrdinaryObjectCreateBody(d);
  if (prototype === "null") body[5] = { op: "i32.const", value: ORDINARY_OBJECT_DESCRIPTOR_ENCODING.nullPrototype };
  if (prototype === "argument") {
    body[0] = { op: "local.get", index: 0 };
    body.splice(
      5,
      1,
      { op: "local.get", index: 0 },
      { op: "object.is_null" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [{ op: "i32.const", value: ORDINARY_OBJECT_DESCRIPTOR_ENCODING.nullPrototype }],
        else: [{ op: "i32.const", value: 0 }],
      },
    );
  }
  return { locals: [], body };
}

export function buildOrdinaryObjectInsertDefinition(d: OrdinaryObjectInsertResources): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  return {
    locals: [
      { name: "arr", type: { kind: "ref", typeIdx: d.propMapTypeIdx } },
      { name: "cap", type: { kind: "i32" } },
      { name: "mask", type: { kind: "i32" } },
      { name: "i", type: { kind: "i32" } },
      { name: "e", type: { kind: "ref_null", typeIdx: d.propEntryTypeIdx } },
      { name: "fkey", type: { kind: "ref_null", typeIdx: d.nativeStrTypeIdx } },
      { name: "keyStr", type: { kind: "ref_null", typeIdx: d.anyStrTypeIdx } },
      { name: "searchAny", type: { kind: "anyref" } },
      { name: "searchIsSym", type: { kind: "i32" } },
      { name: "searchSymId", type: { kind: "i32" } },
      { name: "firstDeletedSlotPlusOne", type: { kind: "i32" } },
    ],
    body: buildOrdinaryObjectInsertBody(d, { firstDeletedSlot: 15 }),
  };
}

type RehashResources = OrdinaryObjectGrowResources & {
  readonly objHashIdx: FuncHandle;
};

/** A grow relocates existing own properties, including on a non-extensible receiver. Only new keys need an extensibility test. */
export function buildOrdinaryObjectGrowDefinition(d: RehashResources): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  const { objectTypeIdx, propMapTypeIdx, propEntryTypeIdx } = d;
  const object = 0,
    old = 1,
    mask = 2,
    cursor = 3,
    oldLen = 4,
    entry = 5,
    table = 6,
    slot = 7;
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const set = (index: number): PlainInstr => ({ op: "local.set", index });
  const relocate: NeutralInstr[] = [
    get(entry),
    { op: "object.non_null" },
    { op: "record.get", type: propEntryTypeIdx, field: PROP_ENTRY_FIELD.key },
    { op: "value.from_object" },
    ...startObjectPropertyProbe(d.objHashIdx, mask, slot),
    ...findVacantPropertySlot(propMapTypeIdx, table, slot, mask),
    get(table),
    get(slot),
    get(entry),
    { op: "sequence.set", type: propMapTypeIdx },
  ];
  return {
    locals: [
      { name: "old", type: { kind: "ref", typeIdx: propMapTypeIdx } },
      { name: "mask", type: { kind: "i32" } },
      { name: "i", type: { kind: "i32" } },
      { name: "oldLen", type: { kind: "i32" } },
      { name: "entry", type: { kind: "ref_null", typeIdx: propEntryTypeIdx } },
      { name: "table", type: { kind: "ref", typeIdx: propMapTypeIdx } },
      { name: "slot", type: { kind: "i32" } },
    ],
    body: [
      get(object),
      { op: "record.get", type: objectTypeIdx, field: OBJECT_FIELD.props },
      { op: "local.tee", index: old },
      { op: "sequence.length" },
      { op: "local.tee", index: oldLen },
      { op: "i32.const", value: 2 },
      { op: "i32.mul" },
      { op: "local.tee", index: mask },
      { op: "sequence.new_default", type: propMapTypeIdx },
      set(table),
      get(mask),
      { op: "i32.const", value: 1 },
      { op: "i32.sub" },
      set(mask),
      ...scanLivePropertyEntries(d, { map: old, cursor, capacity: oldLen, entry }, relocate),
      // Publish only the complete table. Lookups revalidate the hinted slot against its current live key.
      get(object),
      get(table),
      { op: "record.set", type: objectTypeIdx, field: OBJECT_FIELD.props },
      get(object),
      { op: "i32.const", value: 0 },
      { op: "record.set", type: objectTypeIdx, field: OBJECT_FIELD.tombstones },
    ],
  };
}
