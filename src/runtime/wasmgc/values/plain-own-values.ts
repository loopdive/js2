// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9968) `js.object.try-own-values(object) -> list or null`: the answer of `Object.values` for a plain object that lost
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
  objectIs,
  objectNull,
} from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { orNull } from "./one-step-access-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import {
  admitPlainObject,
  eachEntry,
  entryField,
  entryFlag,
  objectField,
  type PlainObjectOperands,
  refuseArrayIndex,
  SCAN_DEPTH,
} from "./plain-own-entries.js";

/**
 * `(object) -> elements or null`: the values in a new sequence. A program with compact records puts the answer for these
 * in front (`compact-record-values.ts`).
 */
export function buildPlainOwnElements(d: PlainObjectOperands & Pick<DenseArrayTypes, "elementsTypeIdx">): Definition {
  const { locals, at } = localSlotTable(1, {
    owner: { name: "owner", type: nullableRef(d.objectTypeIdx) },
    map: { name: "map", type: nullableRef(d.mapTypeIdx) },
    entry: { name: "entry", type: nullableRef(d.entryTypeIdx) },
    cursor: i32Local("cursor"),
    capacity: i32Local("capacity"),
    elements: { name: "elements", type: nullableRef(d.elementsTypeIdx) },
  });
  const { owner, elements } = at;
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...admitPlainObject(d, [get(0)], owner),
          // As many properties as numbers given: these are 0 to `count - 1`, without a gap.
          ...objectField(d, owner, OBJECT_FIELD.count),
          ...objectField(d, owner, OBJECT_FIELD.nextSeq),
          { op: "i32.ne" },
          { op: "br_if", depth: 0 },
          ...objectField(d, owner, OBJECT_FIELD.count),
          { op: "sequence.new_default", type: d.elementsTypeIdx },
          set(elements),
          ...eachEntry(d, at, owner, [
            ...entryFlag(d, at, flags.enumerable | flags.accessor | flags.moduleBinding),
            n(flags.enumerable),
            { op: "i32.ne" },
            ...entryField(d, at, PROP_ENTRY_FIELD.key),
            objectIs(d.propertySymbolType),
            { op: "i32.or" },
            { op: "br_if", depth: SCAN_DEPTH },
            ...refuseArrayIndex(d, at, SCAN_DEPTH),
            get(elements),
            ...entryField(d, at, PROP_ENTRY_FIELD.seq),
            ...entryField(d, at, PROP_ENTRY_FIELD.value),
            { op: "value.from_object" },
            { op: "sequence.set", type: d.elementsTypeIdx },
          ]),
          get(elements),
          { op: "return" },
        ],
      },
      objectNull(d.elementsTypeIdx),
    ],
  };
}

/** The list over the elements that `ownElements` answers. */
export function buildPlainOwnValues(
  dense: DenseArrayTypes,
  createArray: FuncHandle,
  ownElements: FuncHandle,
): Definition {
  const { locals, at } = localSlotTable(1, {
    count: i32Local("count"),
    elements: { name: "elements", type: nullableRef(dense.elementsTypeIdx) },
    array: { name: "array", type: { kind: "externref" } },
  });
  const { count, elements, array } = at;
  return {
    locals,
    body: orNull([
      get(0),
      { op: "value.to_object" },
      { op: "call", funcIdx: ownElements },
      tee(elements),
      { op: "object.is_null" },
      { op: "br_if", depth: 0 },
      get(elements),
      { op: "sequence.length" },
      set(count),
      f64Const(0),
      { op: "call", funcIdx: createArray },
      set(array),
      ...adoptElements(dense, at),
      get(array),
    ]),
  };
}
