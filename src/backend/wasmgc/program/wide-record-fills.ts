// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9597) A constructor's assignments to a new wide record as one step: the record gets all values and the last shape at
// once. A fill remembers the shapes of the last record that got the keys one by one.
import {
  i32Const as n,
  i32Local,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectNull,
  recordGet,
  recordSet,
  whileLoopInstrs,
  miss,
  eqz,
  block,
  unlessSame,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { guardExtensible } from "./record-table-reads.js";
import { comparable, FILL, FIXED, SHAPE, type WideLayout } from "./wide-record-layout.js";
import { publishShape, setFixed } from "./wide-record-values.js";
import { loadWideRecord } from "./wide-record-places.js";
import { type Absence, unchangedPrototypes } from "./wide-record-shapes.js";

// A place whose records keep changing their prototype, or whose keys a prototype has, stops learning.
const LESSONS = 64;

const anyref: ValType = { kind: "anyref" };
const i32: ValType = { kind: "i32" };

/** The fill of a run that assigns the keys in these globals. */
export const fillGlobal = (d: WideLayout, keys: readonly number[]): GlobalDef<NeutralInstr> => ({
  name: "wideFill",
  type: nullableRef(d.fill),
  mutable: false,
  init: [
    ...[objectNull(d.shape), objectNull(d.shape), objectNull(d.shape)],
    ...[objectNull(d.object), n(0), n(0)],
    ...keys.map((index): NeutralInstr => ({ op: "global.get", index })),
    { op: "sequence.new_fixed", type: d.values, length: keys.length },
    n(LESSONS),
    { op: "record.new", type: d.fill },
  ],
});

export const fillerType = (d: WideLayout, integers: readonly boolean[]): FuncTypeDef => ({
  kind: "func",
  params: [anyref, ...integers.map((integer) => (integer ? i32 : anyref)), nullableRef(d.fill)],
  results: [i32],
});

export const learnerType = (d: WideLayout): FuncTypeDef => ({
  kind: "func",
  params: [anyref, nullableRef(d.fill)],
  results: [],
});

/**
 * (object, values, fill): whether the object was a new record and has got the keys of the fill with these values. `fixed`
 * has the slot of each value whose key is a fixed one.
 */
export function wideFiller(
  d: WideLayout,
  typeIdx: number,
  fixed: readonly (number | undefined)[],
  integers: readonly boolean[],
): WasmFunction<NeutralInstr> {
  const fill = 1 + fixed.length;
  const others = fixed.flatMap((slot, i) => (slot === undefined ? [1 + i] : []));
  const { at, locals } = localSlotTable(fill + 1, {
    owner: { name: "owner", type: nullableRef(d.record) },
    to: { name: "to", type: nullableRef(d.shape) },
    values: { name: "values", type: nullableRef(d.values) },
  });
  const learned = (field: keyof typeof FILL): NeutralInstr[] => [get(fill), recordGet(d.fill, FILL[field])];
  // The root-shape check proves that no cell was present or moved. The caller passes
  // a raw i32 only for a known i31 initializer, which fits either numeric representation.
  const initialize = (slot: number | undefined, i: number): NeutralInstr[] => {
    if (slot === undefined) return [];
    const value = get(1 + i);
    if (!integers[i]) return setFixed(d, at.owner, slot, value);
    const store: NeutralInstr[] = [get(at.owner), value];
    if (d.expected!.get(slot)!.kind === "f64") store.push({ op: "f64.convert_i32_s" });
    return [...store, recordSet(d.record, d.fixedField + slot)];
  };
  const fillValues: NeutralInstr[] = [
    ...[...learned("first"), recordGet(d.shape, SHAPE.room), { op: "sequence.new_default", type: d.values } as const],
    set(at.values),
    ...others.flatMap((value, position): NeutralInstr[] => [
      ...[get(at.values), n(position), get(value)],
      { op: "sequence.set", type: d.values },
    ]),
    ...[get(at.owner), get(at.values), recordSet(d.record, d.valuesField)],
  ];
  return {
    name: "__fill_wide_record_" + fixed.map((slot) => slot ?? "x").join("_"),
    typeIdx,
    exported: false,
    locals,
    body: [
      block([
        ...loadWideRecord(d, at.owner, at.to),
        ...[get(at.to), ...learned("from"), ...unlessSame],
        ...guardExtensible(d, at.owner),
        // The shapes can learn of the prototypes anew, each for its own key. So the fill has what held for all keys.
        ...unchangedPrototypes(d, at.owner, (field) =>
          field === "proto" ? [...learned("from"), recordGet(d.shape, SHAPE.proto)] : learned(field),
        ),
        ...[...learned("to"), set(at.to)],
        ...fixed.flatMap(initialize),
        ...(others.length ? fillValues : []),
        ...publishShape(d, at.owner, [get(at.to)]),
        n(1),
        { op: "return" },
      ]),
      n(0),
    ],
  };
}

/**
 * (object, fill): the fill learns the shapes of a record that has just got the keys one by one. It takes them only where
 * every shape of the run knows the same about the prototypes: then all of the keys were absent at one time.
 */
export function wideFillLearner(d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> {
  const fill = 1;
  const { at, locals } = localSlotTable(2, {
    owner: { name: "owner", type: nullableRef(d.record) },
    to: { name: "to", type: nullableRef(d.shape) },
    keys: { name: "keys", type: nullableRef(d.values) },
    first: { name: "first", type: nullableRef(d.shape) },
    from: { name: "from", type: nullableRef(d.shape) },
    slot: i32Local("slot"),
  });
  const left: NeutralInstr[] = [get(fill), recordGet(d.fill, FILL.left)];
  const of = (shape: number, field: keyof typeof SHAPE): NeutralInstr[] => [
    get(shape),
    recordGet(d.shape, SHAPE[field]),
  ];
  const learn = (field: "from" | "first" | "to"): NeutralInstr[] => [
    get(fill),
    get(at[field]),
    recordSet(d.fill, FILL[field]),
  ];
  const unlessEqual: NeutralInstr[] = [{ op: "i32.ne" }, ifEmpty<NeutralInstr>([{ op: "return" }])];
  const unlessShared: NeutralInstr[] = [{ op: "object.same" }, eqz, ifEmpty<NeutralInstr>([{ op: "return" }])];
  return {
    name: "__learn_wide_fill",
    typeIdx,
    exported: false,
    locals,
    body: [
      block([
        ...[...left, eqz, miss],
        ...[get(fill), ...left, n(1), { op: "i32.sub" } as const, recordSet(d.fill, FILL.left)],
        ...loadWideRecord(d, at.owner, at.to),
        ...[get(fill), recordGet(d.fill, FILL.keys), tee(at.keys), { op: "sequence.length" } as const, tee(at.slot)],
        ...[...of(at.to, "count"), { op: "i32.ne" } as const, miss],
        ...[get(at.to), tee(at.from), set(at.first)],
        ...whileLoopInstrs<NeutralInstr>([
          get(at.slot),
          eqz,
          { op: "br_if", depth: 1 },
          ...increment(at.slot, -1),
          ...[get(at.keys), get(at.slot), { op: "sequence.get", type: d.values } as const],
          ...[comparable, ...of(at.from, "key"), ...unlessShared],
          ...[...of(at.from, "top"), ...of(at.to, "top"), ...unlessShared],
          ...[...of(at.from, "protoSeq"), ...of(at.to, "protoSeq"), ...unlessEqual],
          ...[...of(at.from, "topSeq"), ...of(at.to, "topSeq"), ...unlessEqual],
          ...[...of(at.from, "slot"), n(FIXED), { op: "i32.eq" } as const],
          ifEmpty<NeutralInstr>([get(at.from), set(at.first)]),
          ...[...of(at.from, "parent"), set(at.from)],
        ]),
        // The filler writes without a look at the room.
        ...[...of(at.first, "room"), ...of(at.to, "rows"), { op: "i32.lt_u" } as const, miss],
        ...learn("from"),
        ...learn("first"),
        ...learn("to"),
        ...(["top", "protoSeq", "topSeq"] satisfies Absence[]).flatMap((field) => [
          get(fill),
          ...of(at.to, field),
          recordSet(d.fill, FILL[field]),
        ]),
      ]),
    ],
  };
}
