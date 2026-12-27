// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8946) An array that gets an element beyond the end of its sequence, as in `for (i = n - 1; i >= 0; --i) a[i] = 0` or
 * `links[id] = x`, is *filling*: the sequence `filling` holds its elements from the index `first` on, a null there is a
 * hole, and `count` counts the others. The array becomes dense again with the element that closes its last hole. Until
 * then `elements` is null and `size` 0, so whoever asks for a dense array alone goes the ordinary way, and
 * `buildDenseArrayExpose` moves the elements into the table there. JavaScript's null looks like a hole, so an array that
 * holds one is not filled. A dense array has in `count` how many elements it had when it last became dense.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  denseArrayField,
  type DenseArrayTypes,
  type Definition,
  denseLength,
  LARGEST_DENSE_LENGTH,
  nullable,
  writeDenseArrayField,
  writeDenseLength,
} from "./dense-array-bodies.js";
import {
  counterLoopInstrs,
  i32Const,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  maximum,
  minimum,
} from "./emit-idioms.js";

/**
 * The span of a filling array's elements is at most this many places, and {@link PLACES_PER_ELEMENT} more for each. A
 * place takes 4 bytes, and an element in the table some 60. Many short arrays with two elements far apart are the case
 * that keeps the number small.
 */
const FREE_PLACES = 128;
const PLACES_PER_ELEMENT = 8;
/**
 * A dense array of more elements fills again only once it has twice as many as when it last became dense. Each time takes
 * a look at all elements for a null, which `a[i + 1] = x; a[i] = x` in a loop would otherwise make quadratic.
 */
const SHORT_LENGTH = 128;
/** An array without elements begins with room for this many, half of it below the first one. */
const FIRST_PLACES = 16;

const isNull: NeutralInstr = { op: "object.is_null" };
const add: NeutralInstr = { op: "i32.add" };
const subtract: NeutralInstr = { op: "i32.sub" };
const answer = (value: number): NeutralInstr[] => [i32Const(value), { op: "return" }];
const refuse = ifEmpty(answer(0));

const FIRST_LOCAL = 3;
/** The parameters and locals of {@link buildFillArray}. */
const slots = (d: DenseArrayTypes) => {
  const { at, locals } = localSlotTable(FIRST_LOCAL, {
    filling: { name: "filling", type: nullable(d.elementsTypeIdx) },
    larger: { name: "larger", type: nullable(d.elementsTypeIdx) },
    first: i32Local("first"),
    places: i32Local("places"),
    count: i32Local("count"),
    place: i32Local("place"),
    span: i32Local("span"),
    copied: i32Local("copied"),
  });
  return { L: { array: 0, index: 1, value: 2, ...at }, locals };
};
type Slots = ReturnType<typeof slots>["L"];

/** A dense array starts to fill, with its own sequence, or with a new one around the index where it has no element. */
function startFilling(d: DenseArrayTypes, L: Slots, requireFreeChain: readonly NeutralInstr[]): NeutralInstr[] {
  const requireNoNull = counterLoopInstrs<NeutralInstr>({
    i: L.copied,
    bound: [get(L.count)],
    body: [get(L.filling), get(L.copied), { op: "sequence.get", type: d.elementsTypeIdx }, isNull, refuse],
  });
  return [
    get(L.array),
    denseArrayField(d, "elements"),
    tee(L.filling),
    isNull,
    refuse, // The length of an array in the table can be more than a small integer.
    get(L.array),
    denseArrayField(d, "size"),
    tee(L.count),
    i32Const(SHORT_LENGTH),
    { op: "i32.gt_u" },
    get(L.count),
    get(L.array),
    denseArrayField(d, "count"),
    i32Const(1),
    { op: "i32.shl" },
    { op: "i32.lt_u" },
    { op: "i32.and" },
    refuse,
    ...requireFreeChain,
    get(L.count),
    { op: "i32.eqz" },
    ifEmpty(
      [
        i32Const(FIRST_PLACES),
        { op: "sequence.new_default", type: d.elementsTypeIdx },
        set(L.filling),
        get(L.index),
        ...minimum([get(L.index)], [i32Const(FIRST_PLACES / 2)]),
        subtract,
        set(L.first),
      ],
      requireNoNull,
    ),
    get(L.array),
    { op: "object.null", type: d.elementsTypeIdx },
    writeDenseArrayField(d, "elements"),
    get(L.array),
    i32Const(0),
    writeDenseArrayField(d, "size"),
    get(L.array),
    get(L.filling),
    writeDenseArrayField(d, "filling"),
    get(L.array),
    get(L.first),
    writeDenseArrayField(d, "first"),
    get(L.array),
    get(L.count),
    writeDenseArrayField(d, "count"),
  ];
}

/** A sequence twice as long, or down to index 0, with a place for the index, or a refusal where that is too sparse. */
function widen(d: DenseArrayTypes, L: Slots): NeutralInstr[] {
  const below: NeutralInstr[] = [get(L.index), get(L.first), { op: "i32.lt_u" }];
  const end: NeutralInstr[] = [get(L.first), get(L.places), add];
  return [
    ...below,
    ifEmpty(
      [...end, get(L.index), subtract, set(L.span)],
      [get(L.index), get(L.first), subtract, i32Const(1), add, set(L.span)],
    ),
    get(L.span),
    get(L.count),
    i32Const(PLACES_PER_ELEMENT),
    { op: "i32.mul" },
    i32Const(FREE_PLACES),
    add,
    { op: "i32.gt_u" },
    refuse,
    ...maximum([get(L.span)], [get(L.places), i32Const(1), { op: "i32.shl" }]),
    set(L.span),
    i32Const(0),
    set(L.copied),
    ...below,
    ifEmpty([
      // It ends where it ended, and begins with index 0 at the earliest.
      ...minimum([get(L.span)], end),
      tee(L.span),
      get(L.places),
      subtract,
      set(L.copied),
      get(L.first),
      get(L.copied),
      subtract,
      set(L.first),
      get(L.array),
      get(L.first),
      writeDenseArrayField(d, "first"),
    ]),
    get(L.span),
    { op: "sequence.new_default", type: d.elementsTypeIdx },
    tee(L.larger),
    get(L.copied),
    get(L.filling),
    i32Const(0),
    get(L.places),
    { op: "sequence.copy", to: d.elementsTypeIdx, from: d.elementsTypeIdx },
    get(L.array),
    get(L.larger),
    tee(L.filling),
    writeDenseArrayField(d, "filling"),
    get(L.index),
    get(L.first),
    subtract,
    set(L.place),
  ];
}

/**
 * `(array: ref, index: i32, value) -> i32`: whether the write of an element that is no element of a dense array is done.
 * It starts to fill a dense array, or goes on to fill one. A hole asks the prototypes for a setter first.
 */
export function buildFillArray(d: DenseArrayTypes & { readonly indexFreeChain: FuncHandle }): Definition {
  const { L, locals } = slots(d);
  const element: NeutralInstr[] = [get(L.filling), get(L.place)];
  const store: NeutralInstr[] = [...element, get(L.value), { op: "sequence.set", type: d.elementsTypeIdx }];
  const requireFreeChain: NeutralInstr[] = [
    get(L.array),
    { op: "call", funcIdx: d.indexFreeChain },
    { op: "i32.eqz" },
    refuse,
  ];
  const next: NeutralInstr[] = [get(L.index), i32Const(1), add];
  const becomeDense: NeutralInstr[] = [
    get(L.array),
    get(L.filling),
    writeDenseArrayField(d, "elements"),
    get(L.array),
    get(L.count),
    writeDenseArrayField(d, "size"),
    get(L.array),
    { op: "object.null", type: d.elementsTypeIdx },
    writeDenseArrayField(d, "filling"),
  ];
  return {
    locals,
    body: [
      get(L.value),
      isNull,
      get(L.index),
      i32Const(LARGEST_DENSE_LENGTH),
      { op: "i32.ge_u" },
      { op: "i32.or" },
      refuse,
      get(L.array),
      denseArrayField(d, "filling"),
      tee(L.filling),
      isNull,
      ifEmpty(startFilling(d, L, requireFreeChain), [
        get(L.array),
        denseArrayField(d, "first"),
        set(L.first),
        get(L.array),
        denseArrayField(d, "count"),
        set(L.count),
      ]),
      get(L.index),
      get(L.first),
      subtract,
      tee(L.place),
      get(L.filling),
      { op: "sequence.length" },
      tee(L.places),
      { op: "i32.lt_u" },
      ifEmpty([
        ...element,
        { op: "sequence.get", type: d.elementsTypeIdx },
        isNull,
        { op: "i32.eqz" },
        ifEmpty([...store, ...answer(1)]),
      ]),
      // Asked again after a start, which is rare: asked before, every write over an element would pay for it.
      ...requireFreeChain,
      get(L.place),
      get(L.places),
      { op: "i32.ge_u" },
      ifEmpty(widen(d, L)),
      ...store,
      get(L.array),
      get(L.count),
      i32Const(1),
      add,
      tee(L.count),
      writeDenseArrayField(d, "count"),
      get(L.index),
      get(L.array),
      ...denseLength(d),
      { op: "i32.ge_u" },
      ifEmpty(writeDenseLength(d, L.array, next)),
      get(L.count),
      get(L.array),
      ...denseLength(d),
      { op: "i32.eq" },
      ifEmpty(becomeDense),
      i32Const(1),
    ],
  };
}

/** Moves the elements of the ordinary object that `object` pushes into its table, where it is a filling array. */
export const exposeFilling = (
  d: DenseArrayTypes & { readonly expose: FuncHandle },
  object: readonly NeutralInstr[],
): NeutralInstr[] => [
  ...object,
  { op: "object.is", type: d.arrayTypeIdx },
  ifEmpty([
    ...object,
    { op: "object.as", type: d.arrayTypeIdx },
    denseArrayField(d, "filling"),
    isNull,
    ifEmpty([], [...object, { op: "call", funcIdx: d.expose }]),
  ]),
];
