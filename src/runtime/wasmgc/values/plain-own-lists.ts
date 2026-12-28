// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9968) `js.object.try-own-values(object) -> list or null`: the answer of `Object.values`, and (#10006) by
 * `js.object.try-own-entries` that of `Object.entries`, a new array of key and value each, for a plain object that lost
 * no property and holds only enumerable data properties whose keys are names. Reading those runs no code, and the number
 * an entry was created by is the place of its value. Anything else answers null before any change, and the specified
 * steps run (`dynamic-copy-properties.ts`). (#10078) A list of the keys, for `Object.keys`, admits getters too, because it
 * reads no value.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { adoptElements, type Definition, type DenseArrayTypes } from "./dense-array-bodies.js";
import {
  f64Const,
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectNull,
} from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  admitPlainObject,
  eachEntry,
  entryField,
  entryValue,
  objectField,
  passedObject,
  type PlainObjectOperands,
  refuseUnlessData,
  refuseUnlessEnumerable,
  refuseUnlessName,
  SCAN_DEPTH,
  scanSlots,
} from "./plain-own-entries.js";

export type OwnElements = "keys" | "values" | "entries";

type ArrayMaker = { readonly createArray: FuncHandle; readonly dense: DenseArrayTypes };

/** A new array of the first `length` places of the sequence `elements`, which goes to `array`. */
const makeArray = (
  { createArray, dense }: ArrayMaker,
  slots: { readonly array: number; readonly elements: number },
  length: NeutralInstr[],
): NeutralInstr[] => [
  f64Const(0),
  { op: "call", funcIdx: createArray },
  set(slots.array),
  ...adoptElements(dense, slots, length),
  get(slots.array),
];

/**
 * `(object) -> elements or null`: what is listed, in a new sequence. A program with compact records puts the answer
 * for the keys and the values of these in front (`compact-record-lists.ts`).
 */
export function buildPlainOwnElements(d: PlainObjectOperands & ArrayMaker, listed: OwnElements): Definition {
  const elementsTypeIdx = d.dense.elementsTypeIdx;
  const { locals, at } = localSlotTable(1, {
    ...scanSlots(d),
    elements: { name: "elements", type: nullableRef(elementsTypeIdx) },
    pair: { name: "pair", type: nullableRef(elementsTypeIdx) },
    array: { name: "array", type: { kind: "externref" } },
  });
  const { owner, elements, array, pair } = at;
  const makePair = (): NeutralInstr[] => [
    n(2),
    { op: "sequence.new_default", type: elementsTypeIdx },
    set(pair),
    ...[PROP_ENTRY_FIELD.key, PROP_ENTRY_FIELD.value].flatMap((field, place): NeutralInstr[] => [
      get(pair),
      n(place),
      ...entryValue(d, at, field),
      { op: "sequence.set", type: elementsTypeIdx },
    ]),
    ...makeArray(d, { array, elements: pair }, [n(2)]),
  ];
  const { admit, element } = {
    keys: { admit: refuseUnlessEnumerable, element: () => entryValue(d, at, PROP_ENTRY_FIELD.key) },
    values: { admit: refuseUnlessData, element: () => entryValue(d, at, PROP_ENTRY_FIELD.value) },
    entries: { admit: refuseUnlessData, element: makePair },
  }[listed];
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...admitPlainObject(d, owner, [get(0)]),
          // As many properties as numbers given: these are 0 to `count - 1`, without a gap.
          ...objectField(d, owner, OBJECT_FIELD.count),
          ...objectField(d, owner, OBJECT_FIELD.nextSeq),
          { op: "i32.ne" },
          { op: "br_if", depth: 0 },
          ...objectField(d, owner, OBJECT_FIELD.count),
          { op: "sequence.new_default", type: elementsTypeIdx },
          set(elements),
          ...eachEntry(d, at, owner, [
            ...admit(d, at, SCAN_DEPTH),
            ...refuseUnlessName(d, at, SCAN_DEPTH),
            get(elements),
            ...entryField(d, at, PROP_ENTRY_FIELD.seq),
            ...element(),
            { op: "sequence.set", type: elementsTypeIdx },
          ]),
          get(elements),
          { op: "return" },
        ],
      },
      objectNull(elementsTypeIdx),
    ],
  };
}

/** The list over the elements that `ownElements` answers. Where it answers none, `otherwise` runs, by default null. */
export function buildPlainOwnList(
  d: ArrayMaker,
  ownElements: FuncHandle,
  otherwise: Definition = { locals: [], body: [{ op: "value.null" }] },
): Definition {
  const { locals, at } = localSlotTable(1 + otherwise.locals.length, {
    elements: { name: "elements", type: nullableRef(d.dense.elementsTypeIdx) },
    array: { name: "array", type: { kind: "externref" } },
  });
  return {
    locals: [...otherwise.locals, ...locals],
    body: [
      ...passedObject(0),
      { op: "call", funcIdx: ownElements },
      tee(at.elements),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      ifEmpty<NeutralInstr>([...makeArray(d, at, [get(at.elements), { op: "sequence.length" }]), { op: "return" }]),
      ...otherwise.body,
    ],
  };
}
