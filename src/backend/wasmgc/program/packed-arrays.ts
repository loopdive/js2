// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { freshOrdinaryDataEntry } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY as capacity } from "../../../shared/contracts/ordinary-record-layout.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { findVacantPropertySlot } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type { StructTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { field, store, nil, nullable } from "./compact-record-storage.js";

// Count includes the non-enumerable length. Holes, descriptor edits and overflow
// require a dictionary. No user value, including null, can mean an empty slot.
const slots = [0, 1, 2, 3];
const global = (index: number): Instr => ({ op: "global.get", index });
const cast = (typeIdx: number): Instr => ({ op: "ref.cast", typeIdx });
const miss: Instr = { op: "br_if", depth: 0 };
const eqz: Instr = { op: "i32.eqz" };
const absent: Instr = { op: "ref.is_null" };
const base = Object.keys(O).length;
export interface Packed {
  readonly type: number;
  readonly expand: number;
  readonly create: number;
  readonly push: NonNullable<NativeReceiverSlots["arrayPush"]>;
  readonly proof: NonNullable<NativeReceiverSlots["arrayProof"]>;
  readonly length: number;
}

export function planPacked(s: NativeReceiverSlots, type: number, expand: number): Packed | undefined {
  const { arrayCreate: create, arrayPush: push, arrayProof: proof } = s;
  const length = s.hintedLookups?.arrayPushLength;
  if (
    !push ||
    !proof ||
    create === undefined ||
    !length ||
    length.function !== push.function ||
    capacity <= slots.length + 1
  )
    return;
  return { type, expand, create, push, proof, length: length.key };
}
export function packedType(parent: StructTypeDef, s: NativeReceiverSlots): StructTypeDef {
  return {
    kind: "struct",
    name: "$PackedArray",
    final: true,
    superTypeIdx: s.object,
    fields: [
      ...parent.fields,
      ...slots.map((i) => ({ name: "element" + i, type: { kind: "anyref" } as const, mutable: true })),
    ],
  };
}
// Small numeric keys come from the initialized realm pool. No user code
// runs during conversion. Publish the completed dictionary on the same object.
export function expandPacked(s: NativeReceiverSlots, p: Packed): WasmFunction {
  const { object, propMap, propEntry, hashedString } = s;
  const {
    length,
    push: { indexKey: key },
  } = p;
  const entry = (id: Instr[], value: Instr[], seq: number): Instr[] => [
    ...id,
    cast(hashedString),
    tee(3),
    field(hashedString, HASHED_STRING_HASH_FIELD),
    n(capacity - 1),
    { op: "i32.and" },
    set(2),
    ...findVacantPropertySlot(propMap, 1, 2, n(capacity - 1)),
    get(1),
    get(2),
    ...freshOrdinaryDataEntry(
      propEntry,
      [get(3)],
      value,
      seq === 0 ? flags.writable : flags.writable | flags.enumerable | flags.configurable,
      seq,
    ),
    { op: "array.set", typeIdx: propMap },
  ];
  return {
    name: "__materialize_packed",
    typeIdx: p.type + 1,
    exported: false,
    locals: [
      { name: "table", type: nullable(propMap) },
      { name: "probe", type: { kind: "i32" } },
      { name: "key", type: nullable(hashedString) },
    ],
    body: [
      n(capacity),
      { op: "array.new_default", typeIdx: propMap },
      set(1),
      ...entry([global(length)], [get(0), field(object, O.count), n(1), { op: "i32.sub" }, { op: "ref.i31" }], 0),
      ...slots.flatMap((i): Instr[] => [
        get(0),
        field(object, O.count),
        n(i + 1),
        { op: "i32.gt_u" },
        ifEmpty([
          ...entry([n(i), { op: "call", funcIdx: key }], [get(0), field(p.type, base + i)], i + 1),
          get(0),
          nil(flags.noneHeap),
          store(p.type, base + i),
        ]),
      ]),
      get(0),
      get(1),
      store(object, O.props),
      get(1),
    ],
  };
}
export function packedAllocation(
  mod: PhysicalModuleStorage,
  fn: WasmFunction,
  s: NativeReceiverSlots,
  p: Packed,
): WasmFunction | undefined {
  const a = fn.body;
  const index = a.findIndex((op) => op.op === "global.get" && op.index === p.push.arrayPrototype);
  const proto = a[index + 1],
    create = a[index + 2];
  if (
    index < 0 ||
    proto?.op !== "ref.cast" ||
    proto.typeIdx !== s.object ||
    create?.op !== "call" ||
    physicalFunctionIndex(mod, create.funcIdx) !== s.createWithPrototype
  )
    return;
  return {
    ...fn,
    body: [
      ...a.slice(0, index),
      get(0),
      { op: "f64.const", value: 0 },
      { op: "f64.eq" },
      ifEmpty([
        global(p.push.arrayPrototype),
        proto,
        nil(s.propMap),
        n(1),
        n(0),
        n(flags.arrayExotic),
        n(1),
        ...slots.map(() => nil(flags.noneHeap)),
        { op: "struct.new", typeIdx: p.type },
        { op: "return" },
      ]),
      ...a.slice(index),
    ],
  };
}
export function packedPush(fn: WasmFunction, s: NativeReceiverSlots, p: Packed): WasmFunction {
  const obj = s.object;
  const { frontier, links, receiver } = p.proof;
  const owner = 2 + fn.locals.length,
    count = owner + 1;

  const write = (i: number): Instr[] => {
    const put = [get(owner), get(1), store(p.type, base + i)];
    if (i === slots.length - 1) return put;
    return [get(count), n(i + 1), { op: "i32.eq" }, ifEmpty(put, write(i + 1))];
  };
  return {
    ...fn,
    locals: [
      ...fn.locals,
      { name: "packed", type: nullable(p.type) },
      { name: "elementsPlusLength", type: { kind: "i32" } },
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          get(0),
          { op: "ref.test", typeIdx: p.type },
          eqz,
          miss,
          get(0),
          cast(p.type),
          tee(owner),
          field(obj, O.props),
          absent,
          eqz,
          miss,
          get(owner),
          field(obj, O.flags),
          n(flags.arrayExotic),
          { op: "i32.ne" },
          miss,
          get(owner),
          field(obj, O.count),
          tee(count),
          n(slots.length),
          { op: "i32.gt_u" },
          miss,
          global(s.state),
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(count),
          global(frontier),
          { op: "i32.gt_u" },
          miss,
          // The same live links and missing-index frontier as the ordinary push.
          // The previous count is the new array length and one past the index.
          get(owner),
          set(receiver),
          ...links,
          ...write(0),
          get(owner),
          get(count),
          n(1),
          { op: "i32.add" },
          store(obj, O.count),
          get(owner),
          get(count),
          n(1),
          { op: "i32.add" },
          store(obj, O.nextSeq),
          get(count),
          { op: "ref.i31" },
          { op: "return" },
        ],
      },
      ...fn.body,
    ],
  };
}
