// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10809) The place of a literal key remembers objects without the key whose two prototypes lack it too. A root shape
// holds what is known of the prototypes.
import {
  block,
  globalGet,
  localGet as get,
  localSet as set,
  localTee as tee,
  miss,
  eqz,
  i32Const as n,
  ifEmpty,
  nullableRef,
  objectIs,
  objectNull,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { guardOrdinaryObject } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { comparable, PLACE, rootShape, SHAPE, type WideLayout } from "./wide-record-layout.js";
import { rememberPrototypes, unchangedPrototypes } from "./wide-record-shapes.js";

const isNull = { op: "object.is_null" } as const;
const same = { op: "object.same" } as const;

/** What the place knows, the prototype of the object, and the one above it. */
export const absenceLocals = (d: WideLayout) => ({
  seen: { name: "seen", type: nullableRef(d.shape) },
  proto: { name: "proto", type: nullableRef(d.object) },
  top: { name: "top", type: nullableRef(d.object) },
});
export const readLocals = (d: WideLayout) => ({
  ...absenceLocals(d),
  value: { name: "value", type: { kind: "anyref" } as const },
});

interface AbsenceSlots {
  readonly owner: number;
  readonly key: number;
  readonly at: Record<keyof ReturnType<typeof absenceLocals>, number>;
}

/** Leaves unless the prototypes of the owner are still those that `seen` knows to lack the key. */
export const knownAbsence = (d: WideLayout, { owner, at }: AbsenceSlots): NeutralInstr[] =>
  unchangedPrototypes(d, owner, (known) => [get(at.seen), recordGet(d.shape, SHAPE[known])]);

/** Lets `seen` know that both prototypes lack the key. Leaves where one has it. `guard` leaves for other prototypes. */
export function learnAbsence(d: WideLayout, slots: AbsenceSlots, guard: readonly NeutralInstr[]): NeutralInstr[] {
  const { owner, key, at } = slots;
  const parent = recordGet(d.object, O.proto);
  const absentIn = (object: number): NeutralInstr[] => [
    get(object),
    { op: "object.non_null" },
    get(key),
    { op: "call", funcIdx: d.findOwn },
    isNull,
    eqz,
    miss,
  ];
  return [
    ...[get(owner), parent, set(at.proto), ...guard],
    ...[get(at.proto), parent, tee(at.top), isNull, miss],
    ...[get(at.top), parent, isNull, eqz, miss],
    ...guardOrdinaryObject({ objectType: d.object, stringWrapperType: d.stringWrapper }, at.top, miss),
    ...absentIn(at.proto),
    ...absentIn(at.top),
    ...[...rootShape(d, objectNull(d.shape), get(at.proto)), set(at.seen)],
    ...rememberPrototypes(d, at.seen, at.proto, at.top),
  ];
}

/** How many shapes without the key a place remembers, a power of two. */
const SHAPES = 16;

/** Reads of a key that neither the record nor its prototypes have. The field `last` of what is known is the record's shape. */
export function absentReads(
  d: WideLayout,
  slots: AbsenceSlots & {
    readonly place: number;
    readonly shape: number;
    readonly at: Record<keyof ReturnType<typeof readLocals>, number>;
  },
  undefinedGlobal: number,
) {
  const { place, shape, at } = slots;
  const table: NeutralInstr[] = [get(place), recordGet(d.place, PLACE.lacking)];
  const field = (index: number): NeutralInstr[] => [get(shape), recordGet(d.shape, index)];
  const entry: NeutralInstr[] = [
    ...table,
    ...[
      ...field(SHAPE.hash),
      ...field(SHAPE.count),
      { op: "i32.add" } as const,
      n(SHAPES - 1),
      { op: "i32.and" } as const,
    ],
  ];
  return {
    /** Returns for a record with a shape that is known to lack the key. */
    known: block([
      ...[...table, isNull, miss],
      ...[...entry, { op: "sequence.get", type: d.shapes } as const, tee(at.seen), isNull, miss],
      ...[get(at.seen), recordGet(d.shape, SHAPE.last), get(shape), same, eqz, miss],
      ...knownAbsence(d, slots),
      globalGet(undefinedGlobal),
      { op: "return" },
    ]),
    /** Remembers the shape where the value on the stack is undefined because nobody has the key. */
    learn: [
      set(at.value),
      block([
        ...[get(at.value), objectIs(COMPARABLE_OBJECT), eqz, miss],
        ...[get(at.value), comparable, globalGet(undefinedGlobal), comparable, same, eqz, miss],
        ...learnAbsence(
          d,
          slots,
          guardOrdinaryObject({ objectType: d.object, stringWrapperType: d.stringWrapper }, at.proto, miss),
        ),
        ...[get(at.seen), get(shape), recordSet(d.shape, SHAPE.last)],
        ...[...table, isNull],
        ifEmpty<NeutralInstr>([
          ...[get(place), n(SHAPES), { op: "sequence.new_default", type: d.shapes } as const],
          recordSet(d.place, PLACE.lacking),
        ]),
        ...[...entry, get(at.seen), { op: "sequence.set", type: d.shapes } as const],
      ]),
      get(at.value),
    ],
  };
}
