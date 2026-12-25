// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9486) The live entries of a keyed collection (`realm-collection-bodies.ts`) move together, and the vectors get
 * shorter, so that a collection whose entries come and go takes memory for those it has.
 *
 * An iteration in progress may be anywhere between two entries then, and the collection does not know of it. So it
 * remembers a place: entries are numbered in the order they were added, and the place behind entry `n` is `n + 1`. An
 * entry keeps its number when it moves. `places` has the number of each entry that has moved, in ascending order; those
 * added since are numbered on, by `dropped` more than their index. Once 2^31 are used up, the entries that move are
 * numbered from 0 again, and an iteration in progress just then ends early.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { CollectionIndexTable, IndexedCollection } from "./collection-index-bodies.js";
import {
  counterLoopInstrs,
  i32Const,
  i32If,
  i32Local,
  ifEmpty,
  increment,
  localGet,
  localSet,
  localTee,
  nullableRef,
  objectNull,
  recordGet,
  recordSet,
  whileLoopInstrs,
} from "./emit-idioms.js";

/** The parts of the storage that move, as instructions that push them, or store what `value` pushes. */
export interface CompactedCollection extends IndexedCollection, CollectionIndexTable {
  readonly vectorTypeIdx: number;
  readonly vectorArrayTypeIdx: number;
  /** The vectors of the keys and of the values, which may be one. */
  readonly vectors: readonly NeutralInstr[][];
  readonly dropped: NeutralInstr[];
  /** Null while no entry has moved. */
  readonly places: NeutralInstr[];
  setFirst(value: NeutralInstr[]): NeutralInstr[];
  setDropped(value: NeutralInstr[]): NeutralInstr[];
  setPlaces(value: NeutralInstr[]): NeutralInstr[];
}

export const VECTOR_FIELD = { length: 0, data: 1 } as const;
const minus = (left: NeutralInstr[], right: NeutralInstr[]): NeutralInstr[] => [...left, ...right, { op: "i32.sub" }];
const readPlace = (d: CompactedCollection, places: NeutralInstr[], index: number): NeutralInstr[] => [
  ...places,
  localGet(index),
  { op: "sequence.get", type: d.indexTypeIdx },
];

/** The number of entry `index`, where the local `places` has those of the ones that have moved. */
const numberOf = (d: CompactedCollection, places: NeutralInstr[], index: number): NeutralInstr[] => {
  const hasMoved: NeutralInstr[] = [
    ...places,
    { op: "object.is_null" },
    i32If([i32Const(0)], [localGet(index), ...places, { op: "sequence.length" }, { op: "i32.lt_s" }]),
  ];
  return [...hasMoved, i32If(readPlace(d, places, index), [localGet(index), ...d.dropped, { op: "i32.add" }])];
};

/** The place behind the entry at the i32 local `index`. */
export const placeAfter = (d: CompactedCollection, index: number): NeutralInstr[] => [
  ...numberOf(d, d.places, index),
  i32Const(1),
  { op: "i32.add" },
];

/** The locals of {@link indexAtPlace}, from `base` on. */
export const indexAtPlaceLocals = ({ indexTypeIdx }: CollectionIndexTable): LocalDef[] => [
  { name: "places", type: nullableRef(indexTypeIdx) },
  i32Local("end"),
  i32Local("middle"),
];

/** The index of the first entry behind the place in the local `place`, into the local `index`. */
export function indexAtPlace(d: CompactedCollection, place: number, index: number, base: number): NeutralInstr[] {
  const [PLACES, END, MIDDLE] = [base, base + 1, base + 2] as const;
  const search: NeutralInstr[] = whileLoopInstrs<NeutralInstr>([
    localGet(index),
    localGet(END),
    { op: "i32.ge_s" },
    { op: "br_if", depth: 1 },
    localGet(index),
    localGet(END),
    { op: "i32.add" },
    i32Const(1),
    { op: "i32.shr_u" },
    localSet(MIDDLE),
    ...readPlace(d, [localGet(PLACES)], MIDDLE),
    localGet(place),
    { op: "i32.lt_u" },
    ifEmpty([localGet(MIDDLE), i32Const(1), { op: "i32.add" }, localSet(index)], [localGet(MIDDLE), localSet(END)]),
  ]);
  const amongMoved: NeutralInstr[] = [
    localGet(PLACES),
    { op: "sequence.length" },
    localTee(END),
    localGet(index),
    { op: "i32.gt_s" },
    ifEmpty([i32Const(0), localSet(index), ...search]),
  ];
  return [
    ...minus([localGet(place)], d.dropped),
    localSet(index),
    ...d.places,
    localTee(PLACES),
    { op: "object.is_null" },
    ifEmpty([], amongMoved),
  ];
}

/**
 * `(collection)`: the live entries move to the front, in their order, and the vectors end behind them. The hash index
 * goes, and the next entry added makes a new one where one is needed.
 */
export function buildCompactionDefinition(d: CompactedCollection): { locals: LocalDef[]; body: NeutralInstr[] } {
  const [PLACES, FROM, TO] = [1, 2, 3] as const;
  const data = (vector: NeutralInstr[]): NeutralInstr[] => [...vector, recordGet(d.vectorTypeIdx, VECTOR_FIELD.data)];
  const move = (vector: NeutralInstr[]): NeutralInstr[] => [
    ...data(vector),
    localGet(TO),
    ...data(vector),
    localGet(FROM),
    { op: "sequence.get", type: d.vectorArrayTypeIdx },
    { op: "sequence.set", type: d.vectorArrayTypeIdx },
  ];
  /** What lies behind the entries holds nothing any more. */
  const cut = (vector: NeutralInstr[]): NeutralInstr[] => [
    ...data(vector),
    localGet(TO),
    { op: "value.null" },
    ...minus([localGet(FROM)], [localGet(TO)]),
    { op: "sequence.fill", type: d.vectorArrayTypeIdx },
    ...vector,
    localGet(TO),
    recordSet(d.vectorTypeIdx, VECTOR_FIELD.length),
  ];
  return {
    locals: [{ name: "places", type: nullableRef(d.indexTypeIdx) }, i32Local("from"), i32Local("to")],
    body: [
      ...d.size,
      { op: "sequence.new_default", type: d.indexTypeIdx },
      localSet(PLACES),
      ...d.first,
      localSet(FROM),
      ...counterLoopInstrs<NeutralInstr>({
        i: FROM,
        bound: d.used,
        body: [
          ...d.isLive([localGet(FROM)]),
          ifEmpty([
            localGet(PLACES),
            localGet(TO),
            ...numberOf(d, d.places, FROM),
            { op: "sequence.set", type: d.indexTypeIdx },
            ...d.vectors.flatMap(move),
            ...increment(TO),
          ]),
        ],
      }),
      // The keys are both vectors in a Set, so nothing after this reads how many there were.
      ...d.setDropped([...d.dropped, ...minus([localGet(FROM)], [localGet(TO)]), { op: "i32.add" }]),
      ...d.vectors.flatMap(cut),
      ...d.setPlaces([localGet(PLACES)]),
      ...d.dropped,
      i32Const(0),
      { op: "i32.lt_s" },
      ifEmpty([...d.setDropped([i32Const(0)]), ...d.setPlaces([objectNull(d.indexTypeIdx)])]),
      ...d.setFirst([i32Const(0)]),
      ...d.setTable([objectNull(d.indexTypeIdx)]),
      ...d.setFilled([i32Const(0)]),
    ],
  };
}
