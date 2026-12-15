// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { findVacantPropertySlot } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY } from "../../../shared/contracts/ordinary-record-layout.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { StructTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

// The ninth field avoids a second allocation for records just beyond the initial table.
// A table with twice the initial capacity still has room below the growth threshold.
export const RECORD_WIDTH = NATIVE_OBJECT_INITIAL_CAPACITY + 1;
const capacity = 2 * NATIVE_OBJECT_INITIAL_CAPACITY;
const data = flags.writable | flags.enumerable | flags.configurable;
const indices = Array.from({ length: RECORD_WIDTH }, (_, i) => i);
const nil = (typeIdx: number): Instr => ({ op: "ref.null", typeIdx });
const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });

export interface RecordLayout extends NativeReceiverSlots {
  readonly record: number;
  readonly offset: number;
}
export const field = (typeIdx: number, fieldIdx: number): Instr => ({ op: "struct.get", typeIdx, fieldIdx });
export const store = (typeIdx: number, fieldIdx: number): Instr => ({ op: "struct.set", typeIdx, fieldIdx });
export const keySlot = (d: RecordLayout, index: number) => d.offset + index;
export const valueSlot = (d: RecordLayout, index: number) => d.offset + RECORD_WIDTH + index;

export function recordType(parent: StructTypeDef, d: RecordLayout): StructTypeDef {
  return {
    kind: "struct",
    name: "$CompactRecord",
    final: true,
    superTypeIdx: d.object,
    fields: [
      ...parent.fields,
      ...indices.map((i) => ({ name: "key" + i, type: nullable(d.hashedString), mutable: true })),
      ...indices.map((i) => ({ name: "value" + i, type: { kind: "anyref" } as const, mutable: true })),
    ],
  };
}

/** The typed prototype has already been resolved. All JS-visible property storage stays
 * on this exact object, including when a later operation needs a regular dictionary. */
export function allocateRecord(d: RecordLayout): Instr[] {
  return [
    get(0),
    { op: "ref.cast", typeIdx: d.object },
    nil(d.propMap),
    n(0),
    n(0),
    n(0),
    n(0),
    ...indices.map(() => nil(d.hashedString)),
    ...indices.map(() => nil(flags.noneHeap)),
    { op: "struct.new", typeIdx: d.record },
    { op: "return" },
  ];
}

function copySlot(d: RecordLayout, i: number): Instr[] {
  const { record, propMap, propEntry, hashedString } = d;
  const key = keySlot(d, i),
    value = valueSlot(d, i);
  // Match OrdinaryInsert's linear probing, including collisions. Every admitted key has
  // a computed hash. There are no duplicate spellings, accessors or tombstones.
  return [
    get(0),
    field(record, key),
    field(hashedString, HASHED_STRING_HASH_FIELD),
    n(capacity - 1),
    { op: "i32.and" },
    set(2),
    ...findVacantPropertySlot(propMap, 1, 2, n(capacity - 1)),
    get(1),
    get(2),
    get(0),
    field(record, key),
    get(0),
    field(record, value),
    n(data),
    n(i),
    nil(flags.noneHeap),
    nil(flags.noneHeap),
    { op: "struct.new", typeIdx: propEntry },
    { op: "array.set", typeIdx: propMap },
    get(0),
    nil(hashedString),
    store(record, key),
    get(0),
    nil(flags.noneHeap),
    store(record, value),
  ];
}

/** No call, getter or observable write intervenes. Publish the map last. It permanently
 * owns the values from now on, including after delete, redefinition and table growth. */
export function materializer(d: RecordLayout, typeIdx: number): WasmFunction {
  return {
    name: "__materialize_record",
    typeIdx,
    exported: false,
    locals: [
      { name: "table", type: nullable(d.propMap) },
      { name: "probe", type: { kind: "i32" } },
    ],
    body: [
      n(capacity),
      { op: "array.new_default", typeIdx: d.propMap },
      set(1),
      ...indices.flatMap((i): Instr[] => [
        get(0),
        field(d.object, O.count),
        n(i),
        { op: "i32.gt_u" },
        ifEmpty(copySlot(d, i)),
      ]),
      get(0),
      get(1),
      store(d.object, O.props),
      get(1),
    ],
  };
}

/** Retain the ordinary non-null load in place. The slow edge sees the original operand
 * once even if the caller got it via an effectful expression. */
export function mapRead(d: RecordLayout, expand: number, base: number, table: number): Instr[] {
  return [
    tee(base),
    field(d.object, O.props),
    tee(table),
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: nullable(d.propMap) },
      then: [
        get(base),
        { op: "ref.test", typeIdx: d.record },
        {
          op: "if",
          blockType: { kind: "val", type: nullable(d.propMap) },
          then: [get(base), { op: "ref.cast", typeIdx: d.record }, { op: "call", funcIdx: expand }],
          else: [get(table)],
        },
      ],
      else: [get(table)],
    },
  ];
}
