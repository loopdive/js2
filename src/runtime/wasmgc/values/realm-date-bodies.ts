// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import { dateTimeClip, dateTimeValue, storeDateTimeClip } from "./date-time-clip.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { nativeObjectHeader } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

export const DATE_VALUE_FIELD = OBJECT_FIELD.nextSeq + 1;

/** Allocate an ordinary Date object with an inaccessible, clipped millisecond slot. */
export function createRealmDate(
  dateType: number,
  objectType: number,
  mapType: number,
  prototype: number,
  initialize: FuncHandle,
): NeutralInstr[] {
  return [
    { op: "call", funcIdx: initialize },
    ...nativeObjectHeader(objectType, mapType, [{ op: "global.get", index: prototype }], REALM_BRAND.date),
    { op: "local.get", index: 0 },
    ...dateTimeClip(0),
    { op: "record.new", type: dateType },
    { op: "value.from_object" },
  ];
}

export function readRealmDateTime(dateType: number): SourceObjectDefinition {
  return {
    locals: [{ name: "time", type: { kind: "i64" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "object.as", type: dateType },
      { op: "record.get", type: dateType, field: DATE_VALUE_FIELD },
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
      { op: "value.to_object" },
      { op: "object.as", type: dateType },
      { op: "local.set", index: 2 },
      ...storeDateTimeClip(dateType, 2, 1, 3, DATE_VALUE_FIELD),
    ],
  };
}
