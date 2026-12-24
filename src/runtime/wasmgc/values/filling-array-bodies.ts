// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8946) A short array that gets an element beyond the end of its sequence, as in `for (i = n - 1; i >= 0; --i) a[i] = 0`,
 * is *filling*: its elements lie in the sequence `filling`, which is as long as the array, and a null there is a hole. The
 * array becomes dense again with the element that closes its last hole. Until then `elements` is null and `size` 0, so
 * whoever asks for a dense array alone goes the ordinary way, and `buildDenseArrayExpose` moves the elements into the
 * table there. JavaScript's null looks like a hole, so an array that holds one is not filled.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  denseArrayField,
  type DenseArrayTypes,
  type Definition,
  denseLength,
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
  localTee as tee,
} from "./emit-idioms.js";

/** A longer array is not filled: one element of a sparse one would take the room of all, 2 KB at most. V8 asks from 500. */
const LONGEST_FILLING = 512;

const isNull: NeutralInstr = { op: "object.is_null" };
const answer = (value: number): NeutralInstr[] => [i32Const(value), { op: "return" }];
const refuse = ifEmpty(answer(0));

/**
 * `(array: ref, index: i32, value) -> i32`: whether the write of an element that is no element of a dense array is done.
 * It starts to fill a dense array, or goes on to fill one. A hole asks the prototypes for a setter first.
 */
export function buildFillArray(d: DenseArrayTypes & { readonly indexFreeChain: FuncHandle }): Definition {
  const [index, value, filling, length, elements, size, copied, holes] = [1, 2, 3, 4, 5, 6, 7, 8];
  const requireFreeChain: NeutralInstr[] = [
    get(0),
    { op: "call", funcIdx: d.indexFreeChain },
    { op: "i32.eqz" },
    refuse,
  ];
  const requireNoNull = counterLoopInstrs<NeutralInstr>({
    i: copied,
    bound: [get(size)],
    body: [get(elements), get(copied), { op: "sequence.get", type: d.elementsTypeIdx }, isNull, refuse],
  });
  const start: NeutralInstr[] = [
    get(0),
    denseArrayField(d, "elements"),
    tee(elements),
    isNull,
    refuse, // The length of an array in the table can be more than a small integer.
    get(0),
    ...denseLength(d),
    tee(length),
    i32Const(LONGEST_FILLING),
    { op: "i32.gt_u" },
    get(index),
    i32Const(LONGEST_FILLING),
    { op: "i32.ge_u" },
    { op: "i32.or" },
    refuse,
    ...requireFreeChain,
    get(0),
    denseArrayField(d, "size"),
    set(size),
    ...requireNoNull,
    get(index),
    get(length),
    { op: "i32.ge_u" },
    ifEmpty([get(index), i32Const(1), { op: "i32.add" }, set(length), ...writeDenseLength(d, 0, [get(length)])]),
    get(length),
    { op: "sequence.new_default", type: d.elementsTypeIdx },
    tee(filling),
    i32Const(0),
    get(elements),
    i32Const(0),
    get(size),
    { op: "sequence.copy", to: d.elementsTypeIdx, from: d.elementsTypeIdx },
    get(0),
    { op: "object.null", type: d.elementsTypeIdx },
    writeDenseArrayField(d, "elements"),
    get(0),
    i32Const(0),
    writeDenseArrayField(d, "size"),
    get(0),
    get(filling),
    writeDenseArrayField(d, "filling"),
    get(0),
    get(length),
    get(size),
    { op: "i32.sub" },
    writeDenseArrayField(d, "holes"),
  ];
  const element: NeutralInstr[] = [get(filling), get(index)];
  const store: NeutralInstr[] = [...element, get(value), { op: "sequence.set", type: d.elementsTypeIdx }];
  const goOn: NeutralInstr[] = [
    get(index),
    get(filling),
    { op: "sequence.length" },
    { op: "i32.ge_u" },
    refuse,
    ...element,
    { op: "sequence.get", type: d.elementsTypeIdx },
    isNull,
    { op: "i32.eqz" },
    ifEmpty([...store, ...answer(1)]),
    ...requireFreeChain,
  ];
  const becomeDense: NeutralInstr[] = [
    get(0),
    get(filling),
    writeDenseArrayField(d, "elements"),
    get(0),
    get(filling),
    { op: "sequence.length" },
    writeDenseArrayField(d, "size"),
    get(0),
    { op: "object.null", type: d.elementsTypeIdx },
    writeDenseArrayField(d, "filling"),
  ];
  return {
    locals: [
      { name: "filling", type: nullable(d.elementsTypeIdx) },
      i32Local("length"),
      { name: "elements", type: nullable(d.elementsTypeIdx) },
      i32Local("size"),
      i32Local("copied"),
      i32Local("holes"),
    ],
    body: [
      get(value),
      isNull,
      refuse,
      get(0),
      denseArrayField(d, "filling"),
      tee(filling),
      isNull,
      ifEmpty(start, goOn),
      ...store,
      get(0),
      get(0),
      denseArrayField(d, "holes"),
      i32Const(1),
      { op: "i32.sub" },
      tee(holes),
      writeDenseArrayField(d, "holes"),
      get(holes),
      { op: "i32.eqz" },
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
