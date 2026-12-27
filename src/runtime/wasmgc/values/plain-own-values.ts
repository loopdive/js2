// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9968) `js.object.try-own-values(object) -> list or null`: the answer of `Object.values`, and (#10006) by
 * `js.object.try-own-entries` that of `Object.entries`, a new array of key and value each, for a plain object that lost
 * no property and holds only enumerable data properties whose keys are names. Reading those runs no code, and the number
 * an entry was created by is the place of its value. Anything else answers null before any change, and the specified
 * steps run (`dynamic-copy-properties.ts`).
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { adoptElements, type Definition, type DenseArrayTypes } from "./dense-array-bodies.js";
import {
  f64Const,
  i32Const as n,
  i32Local,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
} from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { orNull } from "./one-step-access-bodies.js";
import {
  admitPlainObject,
  eachEntry,
  entryField,
  entryValue,
  objectField,
  type PlainObjectOperands,
  refuseUnlessData,
  refuseUnlessName,
  SCAN_DEPTH,
  scanSlots,
} from "./plain-own-entries.js";

export function buildPlainOwnValues(
  d: PlainObjectOperands & { readonly createArray: FuncHandle; readonly dense: DenseArrayTypes },
  listed: "values" | "entries",
): Definition {
  const { locals, at } = localSlotTable(1, {
    ...scanSlots(d),
    count: i32Local("count"),
    pair: { name: "pair", type: nullableRef(d.dense.elementsTypeIdx) },
    elements: { name: "elements", type: nullableRef(d.dense.elementsTypeIdx) },
    array: { name: "array", type: { kind: "externref" } },
  });
  const { owner, count, elements, array, pair } = at;
  /** A new array of the first `length` places of the sequence `from`. */
  const makeArray = (length: NeutralInstr, from: number): NeutralInstr[] => [
    f64Const(0),
    { op: "call", funcIdx: d.createArray },
    set(array),
    ...adoptElements(d.dense, { array, elements: from }, [length]),
    get(array),
  ];
  const makePair: NeutralInstr[] = [
    n(2),
    { op: "sequence.new_default", type: d.dense.elementsTypeIdx },
    set(pair),
    ...[PROP_ENTRY_FIELD.key, PROP_ENTRY_FIELD.value].flatMap((field, place): NeutralInstr[] => [
      get(pair),
      n(place),
      ...entryValue(d, at, field),
      { op: "sequence.set", type: d.dense.elementsTypeIdx },
    ]),
    ...makeArray(n(2), pair),
  ];
  return {
    locals,
    body: orNull([
      ...admitPlainObject(d, owner),
      // As many properties as numbers given: these are 0 to `count - 1`, without a gap.
      ...objectField(d, owner, OBJECT_FIELD.count),
      tee(count),
      ...objectField(d, owner, OBJECT_FIELD.nextSeq),
      { op: "i32.ne" },
      { op: "br_if", depth: 0 },
      get(count),
      { op: "sequence.new_default", type: d.dense.elementsTypeIdx },
      set(elements),
      ...eachEntry(d, at, owner, [
        ...refuseUnlessData(d, at, SCAN_DEPTH),
        ...refuseUnlessName(d, at, SCAN_DEPTH),
        get(elements),
        ...entryField(d, at, PROP_ENTRY_FIELD.seq),
        ...(listed === "values" ? entryValue(d, at, PROP_ENTRY_FIELD.value) : makePair),
        { op: "sequence.set", type: d.dense.elementsTypeIdx },
      ]),
      ...makeArray(get(count), elements),
    ]),
  };
}
