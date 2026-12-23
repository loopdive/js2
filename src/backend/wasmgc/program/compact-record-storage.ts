// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { Packed } from "./packed-arrays.js";
import { findVacantPropertySlot } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY } from "../../../shared/contracts/ordinary-record-layout.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

// Nine logical fields keep a record compact past the initial table capacity.
// A table with twice the initial capacity still has room below the growth threshold.
export const RECORD_WIDTH = NATIVE_OBJECT_INITIAL_CAPACITY + 1;
const capacity = 2 * NATIVE_OBJECT_INITIAL_CAPACITY;
const data = flags.writable | flags.enumerable | flags.configurable;
export const recordSlots = Array.from({ length: RECORD_WIDTH }, (_, i) => i);
// All logical keys stay in the shared shape. When appending the first overflow
// value, move the last inline value into a private fixed-width tail. Below that
// boundary even the last inline value can be any JS reference, including null.
const inlineWidth = 7;
export const lastInline = inlineWidth - 1;
const inlineSlots = recordSlots.slice(0, inlineWidth);
const tailSlots = recordSlots.slice(lastInline);
export const nil = (typeIdx: number): NeutralInstr => ({ op: "object.null", type: typeIdx });
export const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });

export interface RecordLayout extends NativeReceiverSlots {
  readonly packed?: Packed;
  readonly tail: number;
  readonly shape: number;
  readonly emptyShape: number;
  readonly transition: number;
  readonly record: number;
  readonly offset: number;
  readonly appendWitness?: true;
}
export const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
export const store = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.set",
  type: typeIdx,
  field: fieldIdx,
});
export const appendWitnessField = 3 + RECORD_WIDTH;
export const shapeKey = (d: RecordLayout, index: number) => field(d.shape, 3 + index);
export const readKey = (d: RecordLayout, index: number) => [field(d.record, d.offset), shapeKey(d, index)];
const valueSlot = (d: RecordLayout, index: number) => d.offset + 1 + index;
const valueField = (i: number) => ({ name: "value" + i, type: { kind: "anyref" } as const, mutable: true });

export function tailType(): StructTypeDef {
  return {
    kind: "struct",
    name: "$CompactRecordTail",
    final: true,
    superTypeIdx: -1,
    fields: tailSlots.map(valueField),
  };
}

function inlineValue(d: RecordLayout, owner: number, i: number): NeutralInstr[] {
  return [get(owner), field(d.record, valueSlot(d, i))];
}

function tailRef(d: RecordLayout, owner: number): NeutralInstr[] {
  return [...inlineValue(d, owner, lastInline), { op: "object.as", type: d.tail }];
}

// Count is the discriminant, never the dynamic type of a user-supplied value.
// Compact records grow monotonically. Delete and descriptor edits materialize.
function hasTail(d: RecordLayout, owner: number): NeutralInstr[] {
  return [get(owner), field(d.object, O.count), n(inlineWidth), { op: "i32.gt_u" }];
}

export function loadValue(d: RecordLayout, owner: number, i: number): NeutralInstr[] {
  if (i < lastInline) return inlineValue(d, owner, i);
  const spilled = [...tailRef(d, owner), field(d.tail, i - lastInline)];
  if (i > lastInline) return spilled;
  return [
    ...hasTail(d, owner),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "anyref" } },
      then: spilled,
      else: inlineValue(d, owner, i),
    },
  ];
}

/** An append has a known ordinal. Only replacing the last inline value needs a count check.
 * All guards precede the first store, and no user code runs before count is published. */
export function storeValue(
  d: RecordLayout,
  owner: number,
  i: number,
  value: number,
  mode: "append" | "replace",
): NeutralInstr[] {
  const inline = () => [get(owner), get(value), store(d.record, valueSlot(d, i))];
  if (i < lastInline || (i === lastInline && mode === "append")) return inline();
  if (mode === "append" && i === inlineWidth) {
    return [
      get(owner),
      ...inlineValue(d, owner, lastInline),
      get(value),
      ...tailSlots.slice(2).map(() => nil(flags.noneHeap)),
      { op: "record.new", type: d.tail },
      store(d.record, valueSlot(d, lastInline)),
    ];
  }
  const spilled = [...tailRef(d, owner), get(value), store(d.tail, i - lastInline)];
  return i === lastInline ? [...hasTail(d, owner), ifEmpty(spilled, inline())] : spilled;
}

export function shapeType(d: RecordLayout): StructTypeDef {
  return {
    kind: "struct",
    name: "$RecordShape",
    final: true,
    superTypeIdx: -1,
    fields: [
      { name: "parent", type: nullable(d.shape), mutable: false },
      { name: "added", type: nullable(d.hashedString), mutable: false },
      { name: "hash", type: { kind: "i32" }, mutable: false },
      ...recordSlots.map((i) => ({ name: "key" + i, type: nullable(d.hashedString), mutable: false })),
      ...(d.appendWitness ? [{ name: "appendGeneration", type: { kind: "i32" } as const, mutable: true }] : []),
    ],
  };
}

export function recordType(parent: StructTypeDef, d: RecordLayout): StructTypeDef {
  return {
    kind: "struct",
    name: "$CompactRecord",
    final: true,
    superTypeIdx: d.object,
    fields: [
      ...parent.fields,
      { name: "shape", type: { kind: "ref", typeIdx: d.shape }, mutable: true },
      ...inlineSlots.map(valueField),
    ],
  };
}

/** The typed prototype has already been resolved. All JS-visible property storage stays
 * on this exact object, including when a later operation needs a regular dictionary. */
export function allocateRecord(
  d: RecordLayout,
  prototype: number,
  initial?: { readonly shape: number; readonly values: readonly NeutralInstr[][] },
): NeutralInstr[] {
  return [
    get(prototype),
    { op: "object.as", type: d.object },
    nil(d.propMap),
    n(initial?.values.length ?? 0),
    n(0),
    n(0),
    n(initial?.values.length ?? 0),
    ...(initial
      ? [get(initial.shape), { op: "object.non_null" } as const]
      : [{ op: "global.get", index: d.emptyShape } as const]),
    ...inlineSlots.flatMap((i) => initial?.values[i] ?? [nil(flags.noneHeap)]),
    { op: "record.new", type: d.record },
  ];
}

function copySlot(d: RecordLayout, i: number): NeutralInstr[] {
  const { propMap, propEntry, hashedString } = d;
  // Match OrdinaryInsert's linear probing, including collisions. Every admitted key has
  // a computed hash. There are no duplicate spellings, accessors or tombstones.
  return [
    get(0),
    ...readKey(d, i),
    field(hashedString, HASHED_STRING_HASH_FIELD),
    n(capacity - 1),
    { op: "i32.and" },
    set(2),
    ...findVacantPropertySlot(propMap, 1, 2, n(capacity - 1)),
    get(1),
    get(2),
    get(0),
    ...readKey(d, i),
    ...loadValue(d, 0, i),
    n(data),
    n(i),
    nil(flags.noneHeap),
    nil(flags.noneHeap),
    { op: "record.new", type: propEntry },
    { op: "sequence.set", type: propMap },
  ];
}

/** No call, getter or observable write intervenes. Publish the map last. It permanently
 * owns the values from now on, including after delete, redefinition and table growth. */
export function materializer(d: RecordLayout, typeIdx: number): WasmFunction<NeutralInstr> {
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
      { op: "sequence.new_default", type: d.propMap },
      set(1),
      ...recordSlots.flatMap((i): NeutralInstr[] => [
        get(0),
        field(d.object, O.count),
        n(i),
        { op: "i32.gt_u" },
        ifEmpty(copySlot(d, i)),
      ]),
      // Copy the entire logical row before dropping the shared last slot.
      // No tail ever escapes so unlinking it releases all spilled references.
      ...inlineSlots.flatMap((i) => [get(0), nil(flags.noneHeap), store(d.record, valueSlot(d, i))]),
      get(0),
      { op: "global.get", index: d.emptyShape },
      store(d.record, d.offset),
      get(0),
      get(1),
      store(d.object, O.props),
      get(1),
    ],
  };
}

/** Retain the ordinary non-null load in place. The slow edge sees the original operand
 * once even if the caller got it via an effectful expression. */
export function mapRead(d: RecordLayout, expand: number, base: number, table: number): NeutralInstr[] {
  return [
    tee(base),
    field(d.object, O.props),
    tee(table),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: nullable(d.propMap) },
      then: [
        get(base),
        { op: "object.is", type: d.record },
        {
          op: "if",
          blockType: { kind: "val", type: nullable(d.propMap) },
          then: [get(base), { op: "object.as", type: d.record }, { op: "call", funcIdx: expand }],
          else: d.packed
            ? [
                get(base),
                { op: "object.is", type: d.packed.type },
                {
                  op: "if",
                  blockType: { kind: "val", type: nullable(d.propMap) },
                  then: [get(base), { op: "object.as", type: d.packed.type }, { op: "call", funcIdx: d.packed.expand }],
                  else: [get(table)],
                },
              ]
            : [get(table)],
        },
      ],
      else: [get(table)],
    },
  ];
}
