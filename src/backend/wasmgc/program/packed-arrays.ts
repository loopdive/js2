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
import { SMALL_INDEX_KEY_COUNT } from "../../../runtime/wasmgc/values/string-index-key-body.js";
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
const vectorSlot = base + slots.length;
const dataFlags = flags.writable | flags.configurable | flags.enumerable;
const ret: Instr = { op: "return" };
const is = (typeIdx: number): Instr => ({ op: "ref.test", typeIdx });
const block = (body: Instr[]): Instr => ({ op: "block", blockType: { kind: "empty" }, body });
const vec = (p: Packed, local: number): Instr[] => [get(local), cast(p.dense), field(p.dense, vectorSlot)];
const limit = SMALL_INDEX_KEY_COUNT;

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
  return { type, vector: type + 2, dense: type + 3, expand, create, push, proof, length: length.key };
}
export function packedType(parent: StructTypeDef, s: NativeReceiverSlots): StructTypeDef {
  return {
    kind: "struct",
    name: "$PackedArray",
    final: false,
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
  const entry = (id: Instr[], value: Instr[], seq: number | Instr, mask: Instr = n(capacity - 1)): Instr[] => [
    ...id,
    cast(hashedString),
    tee(3),
    field(hashedString, HASHED_STRING_HASH_FIELD),
    mask,
    { op: "i32.and" },
    set(2),
    ...findVacantPropertySlot(propMap, 1, 2, mask),
    get(1),
    get(2),
    ...freshOrdinaryDataEntry(propEntry, [get(3)], value, seq === 0 ? flags.writable : dataFlags, seq),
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
      { name: "vector", type: nullable(p.vector) },
      { name: "ordinal", type: { kind: "i32" } },
      { name: "mask", type: { kind: "i32" } },
    ],
    body: [
      get(0),
      is(p.dense),
      ifEmpty(expandDense(s, p, entry)),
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
  const createArray = (length: number, typeIdx: number, extra: Instr[]): Instr[] => [
    get(0),
    { op: "f64.const", value: length },
    { op: "f64.eq" },
    ifEmpty([
      global(p.push.arrayPrototype),
      cast(s.object),
      nil(s.propMap),
      n(1),
      n(0),
      n(flags.arrayExotic),
      n(1),
      ...slots.map(() => nil(flags.noneHeap)),
      ...extra,
      { op: "struct.new", typeIdx },
      ret,
    ]),
  ];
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
      ...createArray(0, p.type, []),
      ...(s.arrayDefine !== undefined && s.cursor?.indexKeys ? createArray(1, p.dense, [nil(p.vector)]) : []),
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
          global(s.state),
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(owner),
          field(obj, O.count),
          set(count),
          get(owner),
          is(p.dense),
          ifEmpty(
            [
              ...vec(p, owner),
              absent,
              { op: "br_if", depth: 1 },
              get(count),
              n(limit),
              { op: "i32.gt_u" },
              { op: "br_if", depth: 1 },
            ],
            [
              get(count),
              n(slots.length),
              { op: "i32.gt_u" },
              { op: "br_if", depth: 1 },
              get(count),
              global(frontier),
              { op: "i32.gt_u" },
              { op: "br_if", depth: 1 },
            ],
          ),
          get(owner),
          set(receiver),
          ...links,
          // Only the vector arm may still need a live prototype check.
          get(count),
          global(frontier),
          { op: "i32.gt_u" },
          ifEmpty([
            get(count),
            n(1),
            { op: "i32.sub" },
            { op: "call", funcIdx: p.push.indexKey },
            set(p.proof.indexKey),
            ...p.proof.absences,
          ]),
          get(owner),
          is(p.dense),
          ifEmpty(
            [...vec(p, owner), get(count), n(1), { op: "i32.sub" }, get(1), { op: "array.set", typeIdx: p.vector }],
            write(0),
          ),
          ...publishCount(s, owner, [get(count), n(1), { op: "i32.add" }]),
          get(count),
          { op: "ref.i31" },
          { op: "return" },
        ],
      },
      ...fn.body,
    ],
  };
}

function publishCount(s: NativeReceiverSlots, at: number, count: Instr[]): Instr[] {
  return [O.count, O.nextSeq].flatMap((f): Instr[] => [get(at), cast(s.object), ...count, store(s.object, f)]);
}

// A missing vector denotes the original hole in new Array(1). A live vector
// with no elements represents an empty array after the last pop.
function denseLength(s: NativeReceiverSlots, p: Packed): Instr[] {
  return [
    n(1),
    get(0),
    cast(s.object),
    field(s.object, O.count),
    n(1),
    { op: "i32.sub" },
    ...vec(p, 0),
    absent,
    { op: "select" },
    { op: "ref.i31" },
  ];
}

function expandDense(
  s: NativeReceiverSlots,
  p: Packed,
  entry: (id: Instr[], value: Instr[], seq: number | Instr, mask: Instr) => Instr[],
): Instr[] {
  // Escaping holes and small literals need only the ordinary initial table.
  const mask = get(6);
  return [
    n(capacity - 1),
    n(2 * limit - 1),
    get(0),
    field(s.object, O.count),
    n(capacity >>> 1),
    { op: "i32.le_u" },
    { op: "select" },
    tee(6),
    n(1),
    { op: "i32.add" },
    { op: "array.new_default", typeIdx: s.propMap },
    set(1),
    ...vec(p, 0),
    set(4),
    ...entry([global(p.length)], denseLength(s, p), 0, mask),
    n(1),
    set(5),
    block([
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          get(5),
          get(0),
          field(s.object, O.count),
          { op: "i32.ge_u" },
          { op: "br_if", depth: 1 },
          ...entry(
            [get(5), n(1), { op: "i32.sub" }, { op: "call", funcIdx: p.push.indexKey }],
            [get(4), get(5), n(1), { op: "i32.sub" }, { op: "array.get", typeIdx: p.vector }],
            get(5),
            mask,
          ),
          get(5),
          n(1),
          { op: "i32.add" },
          set(5),
          { op: "br", depth: 0 },
        ],
      },
    ]),
    get(0),
    cast(p.dense),
    nil(p.vector),
    store(p.dense, vectorSlot),
    get(0),
    get(1),
    store(s.object, O.props),
    get(1),
    ret,
  ];
}

const fullWord =
  dataFlags | flags.writableSpecified | flags.configurableSpecified | flags.enumerableSpecified | flags.hasValue;
function guard(s: NativeReceiverSlots, p: Packed): Instr[] {
  return [
    get(0),
    is(p.dense),
    eqz,
    miss,
    get(0),
    cast(s.object),
    field(s.object, O.props),
    absent,
    eqz,
    miss,
    get(0),
    cast(s.object),
    field(s.object, O.flags),
    n(flags.arrayExotic),
    { op: "i32.ne" },
    miss,
    global(s.state),
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
  ];
}
export function stackDefine(fn: WasmFunction, s: NativeReceiverSlots, p: Packed): WasmFunction {
  const keys = s.cursor?.indexKeys;
  if (!keys) return fn;
  return {
    ...fn,
    body: [
      block([
        ...guard(s, p),
        ...vec(p, 0),
        absent,
        eqz,
        miss,
        get(5),
        { op: "f64.const", value: fullWord },
        { op: "f64.ne" },
        miss,
        get(1),
        is(s.hashedString),
        eqz,
        miss,
        get(1),
        cast(s.hashedString),
        global(keys.global),
        n(0),
        { op: "array.get", typeIdx: keys.arrayType },
        cast(s.hashedString),
        { op: "ref.eq" },
        eqz,
        miss,
        get(0),
        cast(p.dense),
        n(limit),
        { op: "array.new_default", typeIdx: p.vector },
        store(p.dense, vectorSlot),
        ...vec(p, 0),
        n(0),
        get(2),
        { op: "array.set", typeIdx: p.vector },
        ...publishCount(s, 0, [n(2)]),
        n(1),
        ret,
      ]),
      ...fn.body,
    ],
  };
}
export function stackPop(fn: WasmFunction, s: NativeReceiverSlots, p: Packed): WasmFunction {
  const i = 1 + fn.locals.length,
    item = i + 1;
  return {
    ...fn,
    locals: [
      ...fn.locals,
      { name: "tailIndex", type: { kind: "i32" } },
      { name: "tailItem", type: { kind: "anyref" } },
    ],
    body: [
      block([
        ...guard(s, p),
        get(0),
        cast(s.object),
        field(s.object, O.count),
        n(2),
        { op: "i32.sub" },
        tee(i),
        n(limit),
        { op: "i32.ge_u" },
        miss,
        ...vec(p, 0),
        get(i),
        { op: "array.get", typeIdx: p.vector },
        tee(item),
        absent,
        miss,
        ...vec(p, 0),
        get(i),
        nil(flags.noneHeap),
        { op: "array.set", typeIdx: p.vector },
        ...publishCount(s, 0, [get(i), n(1), { op: "i32.add" }]),
        get(item),
        ret,
      ]),
      ...fn.body,
    ],
  };
}

export function stackGet(fn: WasmFunction, s: NativeReceiverSlots, p: Packed): WasmFunction {
  return {
    ...fn,
    body: [
      block([
        ...guard(s, p),
        get(1),
        is(s.hashedString),
        eqz,
        miss,
        get(1),
        cast(s.hashedString),
        global(p.length),
        cast(s.hashedString),
        { op: "ref.eq" },
        eqz,
        miss,
        ...denseLength(s, p),
        ret,
      ]),
      ...fn.body,
    ],
  };
}

// The unsigned check rejects both the original hole and a popped empty array.
// A null value signals a miss to the existing reader without changing the array.
export function denseTail(s: NativeReceiverSlots, p: Packed, arr: number): Instr[] {
  const index: Instr[] = [get(arr), field(s.object, O.count), n(2), { op: "i32.sub" }];
  return [
    get(arr),
    is(p.dense),
    eqz,
    miss,
    get(arr),
    field(s.object, O.props),
    absent,
    eqz,
    miss,
    ...index,
    n(limit),
    { op: "i32.ge_u" },
    miss,
    ...vec(p, arr),
    ...index,
    { op: "array.get", typeIdx: p.vector },
  ];
}

export function stackTail(fn: WasmFunction, s: NativeReceiverSlots, p: Packed): WasmFunction {
  const outer = fn.body[0];
  if (outer?.op !== "block") return fn;
  const ops = outer.body;
  const pos = ops.findIndex(
    (op, i) =>
      op.op === "i32.const" &&
      op.value === flags.arrayExotic &&
      ops[i - 1]?.op === "struct.get" &&
      ops[i + 1]?.op === "i32.and" &&
      ops[i + 2]?.op === "i32.eqz" &&
      ops[i + 3]?.op === "br_if",
  );
  const flagsRead = ops[pos - 1],
    exit = ops[pos + 3];
  if (
    pos < 0 ||
    flagsRead?.op !== "struct.get" ||
    flagsRead.typeIdx !== s.object ||
    flagsRead.fieldIdx !== O.flags ||
    exit?.op !== "br_if" ||
    exit.depth !== 0 ||
    outer.blockType.kind !== "empty"
  )
    return fn;
  const owner = ops[pos - 2];
  if (owner?.op !== "local.tee" && owner?.op !== "local.get") return fn;
  const arr = owner.index;
  const fast = block([...denseTail(s, p, arr), ret]);
  return {
    ...fn,
    body: [{ ...outer, body: [...ops.slice(0, pos + 4), fast, ...ops.slice(pos + 4)] }, ...fn.body.slice(1)],
  };
}
