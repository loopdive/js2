// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  counterLoopInstrs,
  exactUnsignedIndex,
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { freshOrdinaryDataEntry } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY as capacity } from "../../../shared/contracts/ordinary-record-layout.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { findVacantPropertySlot } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { SMALL_INDEX_KEY_COUNT } from "../../../runtime/wasmgc/values/string-index-key-body.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { field, store, nil, nullable } from "./compact-record-storage.js";
import {
  type Packed,
  base,
  packedArrayGuard,
  publishCount,
  slots,
  spilledVector,
  vec,
  vectorSlot,
} from "./packed-array-storage.js";

export { type Packed, packedPush } from "./packed-array-storage.js";

const global = (index: number): PlainInstr => ({ op: "global.get", index });
const cast = (typeIdx: number): NeutralInstr => ({ op: "object.as", type: typeIdx });
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eqz: NeutralInstr = { op: "i32.eqz" };
const absent: NeutralInstr = { op: "object.is_null" };
const dataFlags = flags.writable | flags.configurable | flags.enumerable;
const ret: NeutralInstr = { op: "return" };
const is = (typeIdx: number): NeutralInstr => ({ op: "object.is", type: typeIdx });
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });
const limit = SMALL_INDEX_KEY_COUNT;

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

// The count includes the non-enumerable length. For new Array(1) the
// absent vector denotes a hole: length is one, but no index is readable.
// A live vector with zero entries is an empty array after the last pop.
function elementCount(s: NativeReceiverSlots): NeutralInstr[] {
  return [get(0), cast(s.object), field(s.object, O.count), n(1), { op: "i32.sub" }];
}

function packedLength(s: NativeReceiverSlots, p: Packed): NeutralInstr[] {
  return [
    get(0),
    is(p.dense),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [n(1), ...elementCount(s), ...vec(p, 0), absent, { op: "select" }],
      else: elementCount(s),
    },
    { op: "integer.box" },
  ];
}

function hasSpill(s: NativeReceiverSlots): NeutralInstr[] {
  return [get(0), cast(s.object), field(s.object, O.count), n(slots.length + 1), { op: "i32.gt_u" }];
}

// Use one table and one insertion loop for both vector layouts. The growing
// vector doubles from a power of two, so twice its capacity also gives a
// valid table mask with room for the length property.
function prepareTable(
  s: NativeReceiverSlots,
  p: Packed,
  { vector, mask, table }: { vector: number; mask: number; table: number },
): NeutralInstr[] {
  return [
    n(capacity - 1),
    set(mask),
    get(0),
    is(p.dense),
    ifEmpty(
      [
        ...vec(p, 0),
        set(vector),
        get(0),
        field(s.object, O.count),
        n(capacity >>> 1),
        { op: "i32.gt_u" },
        ifEmpty([n(2 * limit - 1), set(mask)]),
      ],
      [
        ...hasSpill(s),
        ifEmpty([
          ...spilledVector(p, 0),
          tee(vector),
          { op: "sequence.length" },
          n(2),
          { op: "i32.mul" },
          n(1),
          { op: "i32.sub" },
          set(mask),
        ]),
      ],
    ),
    get(mask),
    n(1),
    { op: "i32.add" },
    { op: "sequence.new_default", type: s.propMap },
    set(table),
  ];
}

// Small keys are prehashed. Each higher index first passed the prototype
// lookup, which hashes the cached key before the frontier can advance.
// No user code runs during conversion. Publish the completed table last.
export function expandPacked(s: NativeReceiverSlots, p: Packed): WasmFunction<NeutralInstr> {
  const { object, propMap, propEntry, hashedString } = s;
  const {
    length,
    push: { indexKey: key },
  } = p;
  const { at, locals } = localSlotTable(1, {
    table: { name: "table", type: nullable(propMap) },
    probe: { name: "probe", type: { kind: "i32" } },
    key: { name: "key", type: nullable(hashedString) },
    vector: { name: "vector", type: nullable(p.vector) },
    ordinal: { name: "ordinal", type: { kind: "i32" } },
    mask: { name: "mask", type: { kind: "i32" } },
  });
  const entry = (id: NeutralInstr[], value: NeutralInstr[], seq: number | NeutralInstr): NeutralInstr[] => [
    ...id,
    cast(hashedString),
    tee(at.key),
    field(hashedString, HASHED_STRING_HASH_FIELD),
    get(at.mask),
    { op: "i32.and" },
    set(at.probe),
    ...findVacantPropertySlot(propMap, at.table, at.probe, get(at.mask)),
    get(at.table),
    get(at.probe),
    ...freshOrdinaryDataEntry(propEntry, [get(at.key)], value, seq === 0 ? flags.writable : dataFlags, seq),
    { op: "sequence.set", type: propMap },
  ];
  return {
    name: "__materialize_packed",
    typeIdx: p.type + 1,
    exported: false,
    locals,
    body: [
      ...prepareTable(s, p, at),
      ...entry([global(length)], packedLength(s, p), 0),
      get(at.vector),
      absent,
      ifEmpty(
        slots.flatMap((i): NeutralInstr[] => [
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
        [
          n(1),
          set(at.ordinal),
          ...counterLoopInstrs({
            i: at.ordinal,
            bound: [get(0), field(object, O.count)],
            body: entry(
              [get(at.ordinal), n(1), { op: "i32.sub" }, { op: "call", funcIdx: key }],
              [get(at.vector), get(at.ordinal), n(1), { op: "i32.sub" }, { op: "sequence.get", type: p.vector }],
              get(at.ordinal),
            ),
          }),
          get(0),
          is(p.dense),
          ifEmpty(
            [get(0), cast(p.dense), nil(p.vector), store(p.dense, vectorSlot)],
            [get(0), nil(flags.noneHeap), store(p.type, base)],
          ),
        ],
      ),
      get(0),
      get(at.table),
      store(object, O.props),
      get(at.table),
    ],
  };
}

export function packedAllocation(
  mod: PhysicalModuleStorage<NeutralInstr>,
  fn: WasmFunction<NeutralInstr>,
  s: NativeReceiverSlots,
  p: Packed,
): WasmFunction<NeutralInstr> | undefined {
  const createArray = (length: number, typeIdx: number, extra: NeutralInstr[]): NeutralInstr[] => [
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
      { op: "record.new", type: typeIdx },
      ret,
    ]),
  ];
  const a = fn.body;
  const index = a.findIndex((op) => op.op === "global.get" && op.index === p.push.arrayPrototype);
  const proto = a[index + 1],
    create = a[index + 2];
  if (
    index < 0 ||
    proto?.op !== "object.as" ||
    proto.nullable ||
    proto.type !== s.object ||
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

const fullWord =
  dataFlags | flags.writableSpecified | flags.configurableSpecified | flags.enumerableSpecified | flags.hasValue;

export function stackDefine(
  fn: WasmFunction<NeutralInstr>,
  s: NativeReceiverSlots,
  p: Packed,
): WasmFunction<NeutralInstr> {
  const keys = s.cursor?.indexKeys;
  if (!keys) return fn;
  return {
    ...fn,
    body: [
      block([
        ...packedArrayGuard(s, p.dense),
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
        { op: "sequence.get", type: keys.arrayType },
        cast(s.hashedString),
        { op: "object.same" },
        eqz,
        miss,
        get(0),
        cast(p.dense),
        n(limit),
        { op: "sequence.new_default", type: p.vector },
        store(p.dense, vectorSlot),
        ...vec(p, 0),
        n(0),
        get(2),
        { op: "sequence.set", type: p.vector },
        ...publishCount(s, 0, [n(2)]),
        n(1),
        ret,
      ]),
      ...fn.body,
    ],
  };
}

export function stackPop(
  fn: WasmFunction<NeutralInstr>,
  s: NativeReceiverSlots,
  p: Packed,
): WasmFunction<NeutralInstr> {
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
        ...packedArrayGuard(s, p.dense),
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
        { op: "sequence.get", type: p.vector },
        tee(item),
        absent,
        miss,
        ...vec(p, 0),
        get(i),
        nil(flags.noneHeap),
        { op: "sequence.set", type: p.vector },
        ...publishCount(s, 0, [get(i), n(1), { op: "i32.add" }]),
        get(item),
        ret,
      ]),
      ...fn.body,
    ],
  };
}

// The bounds check excludes the original hole before either vector is read.
export function indexRead(
  fn: WasmFunction<NeutralInstr>,
  s: NativeReceiverSlots,
  p: Packed,
): WasmFunction<NeutralInstr> {
  const index = 2 + fn.locals.length;
  const read = (vector: NeutralInstr[]): NeutralInstr[] => [
    ...vector,
    get(index),
    { op: "sequence.get", type: p.vector },
    ret,
  ];
  return {
    ...fn,
    locals: [...fn.locals, { name: "packedIndex", type: { kind: "i32" } }],
    body: [
      block([
        ...packedArrayGuard(s, p.type),
        ...exactUnsignedIndex(1, index, miss),
        get(index),
        ...elementCount(s),
        { op: "i32.ge_u" },
        miss,
        get(0),
        is(p.dense),
        ifEmpty(read(vec(p, 0))),
        ...hasSpill(s),
        ifEmpty(read(spilledVector(p, 0))),
        ...slots.flatMap((i): NeutralInstr[] => {
          const value = [get(0), cast(p.type), field(p.type, base + i), ret];
          if (i === slots.length - 1) return value;
          return [get(index), n(i), { op: "i32.eq" }, ifEmpty(value)];
        }),
      ]),
      ...fn.body,
    ],
  };
}

export function stackGet(
  fn: WasmFunction<NeutralInstr>,
  s: NativeReceiverSlots,
  p: Packed,
): WasmFunction<NeutralInstr> {
  return {
    ...fn,
    body: [
      block([
        ...packedArrayGuard(s, p.type),
        get(1),
        is(s.hashedString),
        eqz,
        miss,
        get(1),
        cast(s.hashedString),
        global(p.length),
        cast(s.hashedString),
        { op: "object.same" },
        eqz,
        miss,
        ...packedLength(s, p),
        ret,
      ]),
      ...fn.body,
    ],
  };
}

// The unsigned check rejects both the original hole and a popped empty array.
// A null value signals a miss to the existing reader without changing the array.
export function denseTail(s: NativeReceiverSlots, p: Packed, arr: number): NeutralInstr[] {
  const index: NeutralInstr[] = [get(arr), field(s.object, O.count), n(2), { op: "i32.sub" }];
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
    { op: "sequence.get", type: p.vector },
  ];
}

export function stackTail(
  fn: WasmFunction<NeutralInstr>,
  s: NativeReceiverSlots,
  p: Packed,
): WasmFunction<NeutralInstr> {
  const outer = fn.body[0];
  if (outer?.op !== "block") return fn;
  const ops = outer.body;
  const pos = ops.findIndex(
    (op, i) =>
      op.op === "i32.const" &&
      op.value === flags.arrayExotic &&
      ops[i - 1]?.op === "record.get" &&
      ops[i + 1]?.op === "i32.and" &&
      ops[i + 2]?.op === "i32.eqz" &&
      ops[i + 3]?.op === "br_if",
  );
  const flagsRead = ops[pos - 1],
    exit = ops[pos + 3];
  if (
    pos < 0 ||
    flagsRead?.op !== "record.get" ||
    flagsRead.type !== s.object ||
    flagsRead.field !== O.flags ||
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
