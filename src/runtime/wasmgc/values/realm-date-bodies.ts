// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import { dateTimeClip, dateTimeValue, storeDateTimeClip } from "./date-time-clip.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY, ordinaryObjectStorageFields } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

export const DATE_VALUE_FIELD = OBJECT_FIELD.nextSeq + 1;

/** Allocate an ordinary Date object with an inaccessible, clipped millisecond slot. */
export function createRealmDate(
  dateType: number,
  objectType: number,
  mapType: number,
  prototype: number,
  initialize: FuncHandle,
): Instr[] {
  return [
    { op: "call", funcIdx: initialize },
    { op: "global.get", index: prototype },
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: objectType },
    ...ordinaryObjectStorageFields(mapType, NATIVE_OBJECT_INITIAL_CAPACITY, REALM_BRAND.date),
    { op: "local.get", index: 0 },
    ...dateTimeClip(0),
    { op: "struct.new", typeIdx: dateType },
    { op: "extern.convert_any" },
  ];
}

export function readRealmDateTime(dateType: number): SourceObjectDefinition {
  return {
    locals: [{ name: "time", type: { kind: "i64" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: dateType },
      { op: "struct.get", typeIdx: dateType, fieldIdx: DATE_VALUE_FIELD },
      { op: "local.set", index: 1 },
      ...dateTimeValue(1),
    ],
  };
}

export function writeRealmDateTime(dateType: number): SourceObjectDefinition {
  return {
    locals: [
      { name: "date", type: { kind: "ref_null", typeIdx: dateType } },
      { name: "time", type: { kind: "i64" } },
    ],
    body: [
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: dateType },
      { op: "local.set", index: 2 },
      ...storeDateTimeClip(dateType, 2, 1, 3, DATE_VALUE_FIELD),
    ],
  };
}
