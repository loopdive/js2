// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  objectAs,
  recordGet,
  recordSet,
  objectNull,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { CACHED_INDEX_KEY_LIMIT, SMALL_INDEX_KEY_COUNT } from "../../../runtime/wasmgc/values/string-index-key-body.js";
import { ANY_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { checkArrayPushIndex } from "./array-push-absence.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

export interface Packed {
  readonly type: number;
  readonly dense: number;
  readonly vector: number;
  readonly expand: number;
  readonly create: number;
  readonly push: NonNullable<NativeReceiverSlots["arrayPush"]>;
  readonly proof: NonNullable<NativeReceiverSlots["arrayProof"]>;
  readonly length: number;
}

// $PackedArray grows monotonically: once the four inline slots fill, slot
// zero holds a private vector until materialization. $DenseArray is a subtype
// with its own fixed vector for single-element literals and push/pop stacks.
export const slots = [0, 1, 2, 3];
export const base = Object.keys(O).length;
export const vectorSlot = base + slots.length;
const miss: NeutralInstr = { op: "br_if", depth: 0 };

export function vec(p: Packed, local: number): NeutralInstr[] {
  return [get(local), objectAs(p.dense), recordGet(p.dense, vectorSlot)];
}

// Only after excluding $DenseArray and proving count > slots.length + 1.
// Testing the user value in slot zero would be ambiguous.
export function spilledVector(p: Packed, local: number): NeutralInstr[] {
  return [get(local), objectAs(p.type), recordGet(p.type, base), objectAs(p.vector)];
}

export function packedArrayGuard(s: NativeReceiverSlots, type: number, owner?: number): NeutralInstr[] {
  return [
    get(0),
    { op: "object.is", type },
    { op: "i32.eqz" },
    miss,
    get(0),
    objectAs(type),
    ...(owner === undefined ? [] : [tee(owner)]),
    recordGet(s.object, O.props),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    miss,
    ...(owner === undefined ? [get(0), objectAs(type)] : [get(owner)]),
    recordGet(s.object, O.flags),
    n(flags.arrayExotic),
    { op: "i32.ne" },
    miss,
    { op: "global.get", index: s.state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
  ];
}

export function publishCount(s: NativeReceiverSlots, at: number, count: NeutralInstr[]): NeutralInstr[] {
  return [O.count, O.nextSeq].flatMap((f): NeutralInstr[] => [
    get(at),
    objectAs(s.object),
    ...count,
    recordSet(s.object, f),
  ]);
}

interface PushLocals {
  readonly owner: number;
  readonly count: number;
  readonly items: number;
  readonly previous: number;
}

function firstSpill(p: Packed, { owner, items }: PushLocals): NeutralInstr[] {
  return [
    n(2 * slots.length),
    { op: "sequence.new_default", type: p.vector },
    set(items),
    ...slots.flatMap((i): NeutralInstr[] => [
      get(items),
      n(i),
      get(owner),
      recordGet(p.type, base + i),
      { op: "sequence.set", type: p.vector },
      ...(i === 0 ? [] : [get(owner), objectNull(ANY_OBJECT), recordSet(p.type, base + i)]),
    ]),
    get(owner),
    get(items),
    recordSet(p.type, base),
  ];
}

function growSpill(p: Packed, { owner, count, items, previous }: PushLocals): NeutralInstr[] {
  return [
    ...spilledVector(p, owner),
    tee(items),
    { op: "sequence.length" },
    get(count),
    { op: "i32.lt_u" },
    ifEmpty([
      get(items),
      tee(previous),
      { op: "sequence.length" },
      n(2),
      { op: "i32.mul" },
      { op: "sequence.new_default", type: p.vector },
      set(items),
      get(items),
      n(0),
      get(previous),
      n(0),
      get(previous),
      { op: "sequence.length" },
      { op: "sequence.copy", to: p.vector, from: p.vector },
      get(owner),
      get(items),
      recordSet(p.type, base),
    ]),
  ];
}

function appendPacked(p: Packed, at: PushLocals): NeutralInstr[] {
  const { owner, count, items } = at;
  const write = (i: number): NeutralInstr[] => {
    const put = [get(owner), get(1), recordSet(p.type, base + i)];
    if (i === slots.length - 1) return put;
    return [get(count), n(i + 1), { op: "i32.eq" }, ifEmpty(put, write(i + 1))];
  };
  return [
    get(count),
    n(slots.length),
    { op: "i32.le_u" },
    ifEmpty(write(0), [
      get(count),
      n(slots.length + 1),
      { op: "i32.eq" },
      ifEmpty(firstSpill(p, at), growSpill(p, at)),
      get(items),
      get(count),
      n(1),
      { op: "i32.sub" },
      get(1),
      { op: "sequence.set", type: p.vector },
    ]),
  ];
}

// Count includes the length property, so the old count is the new length.
// Resolve inherited indices before the first store or storage transition.
export function packedPush(
  fn: WasmFunction<NeutralInstr>,
  s: NativeReceiverSlots,
  p: Packed,
): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(2 + fn.locals.length, {
    owner: { name: "packed", type: nullableRef(p.type) },
    count: { name: "elementsPlusLength", type: { kind: "i32" } },
    items: { name: "elements", type: nullableRef(p.vector) },
    previous: { name: "previous", type: nullableRef(p.vector) },
  });
  const { owner, count } = at;
  const index = (): NeutralInstr[] => [get(count), n(1), { op: "i32.sub" }];
  return {
    ...fn,
    locals: [...fn.locals, ...locals],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...packedArrayGuard(s, p.type, owner),
          get(owner),
          recordGet(s.object, O.count),
          set(count),
          get(owner),
          { op: "object.is", type: p.dense },
          ifEmpty(
            [
              ...vec(p, owner),
              { op: "object.is_null" },
              { op: "br_if", depth: 1 },
              get(count),
              n(SMALL_INDEX_KEY_COUNT),
              { op: "i32.gt_u" },
              { op: "br_if", depth: 1 },
            ],
            [get(count), n(CACHED_INDEX_KEY_LIMIT), { op: "i32.gt_u" }, { op: "br_if", depth: 1 }],
          ),
          get(owner),
          set(p.proof.receiver),
          ...checkArrayPushIndex(p.proof, index, p.push.indexKey),
          get(owner),
          { op: "object.is", type: p.dense },
          ifEmpty([...vec(p, owner), ...index(), get(1), { op: "sequence.set", type: p.vector }], appendPacked(p, at)),
          ...publishCount(s, owner, [get(count), n(1), { op: "i32.add" }]),
          get(count),
          { op: "integer.box" },
          { op: "return" },
        ],
      },
      ...fn.body,
    ],
  };
}
