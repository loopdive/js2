// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8552) The property operations that take an integer index as an f64 (`js.object.get-index` and its siblings): the
 * index becomes its key, then the function of the general operation answers, so every kind of object keeps the one
 * implementation it has. (#8536) A dense array answers first for its elements and the place behind the last one, then
 * (#8946) a filling one for its elements. (#9602) A hole of either is read here while no prototype has an index. (#9036)
 * Then a TypedArray answers for its own (`realm-typed-array-access.ts`).
 */
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { IndexOperation } from "../../../shared/contracts/index-operations.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  denseArrayField,
  type DenseArrayOperations,
  denseLocals,
  dropLastElement,
  LARGEST_DENSE_LENGTH,
  requireDense,
  requireFillingElement,
} from "./dense-array-bodies.js";
import {
  block,
  f64Const as f64,
  i32Const,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  miss,
} from "./emit-idioms.js";

const [OBJECT, INDEX, VALUE] = [0, 1, 2];
const PARAMETERS = { get: 2, has: 2, set: 3, create: 3, delete: 2 } satisfies Record<IndexOperation, number>;

/** What each general operation takes after the object and the key. */
const OPERANDS_AFTER_KEY = {
  get: [get(OBJECT)],
  has: [],
  set: [get(VALUE), get(OBJECT)],
  create: [get(VALUE), f64(FULL_DATA_DESCRIPTOR)],
  delete: [],
} satisfies Record<IndexOperation, PlainInstr[]>;

/** `numberKey` answers the key of an f64 index, `general` is the operation on a key. */
export function buildIndexOperationDefinition(
  operation: IndexOperation,
  {
    numberKey,
    general,
    arrays,
    undefinedValue,
  }: {
    readonly numberKey: FuncHandle;
    readonly general: FuncHandle;
    readonly arrays?: DenseArrayOperations;
    readonly undefinedValue: readonly NeutralInstr[];
  },
): { locals: LocalDef[]; body: NeutralInstr[]; ordinaryHits: number } {
  const dense = arrays && denseIndexOperation(operation, arrays, undefinedValue);
  return {
    locals: dense?.locals ?? [],
    // A dense array is no TypedArray.
    ordinaryHits: dense?.body.length ?? 0,
    body: [
      ...(dense?.body ?? []),
      get(OBJECT),
      get(INDEX),
      { op: "call", funcIdx: numberKey },
      ...OPERANDS_AFTER_KEY[operation],
      { op: "call", funcIdx: general },
    ],
  };
}

/** Returns the answer where the object is a dense array and the index one of its elements or the place behind the last. */
function denseIndexOperation(
  operation: IndexOperation,
  d: DenseArrayOperations,
  undefinedValue: readonly NeutralInstr[],
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { at, locals } = denseLocals(d, PARAMETERS[operation]);
  const index = at.elements + 1;
  const element: NeutralInstr[] = [get(at.elements), get(index)];
  const answer = (value: number): NeutralInstr[] => [i32Const(value), { op: "return" }];
  const store: NeutralInstr[] = [...element, get(VALUE), { op: "sequence.set", type: d.elementsTypeIdx }];
  const append: NeutralInstr[] = [
    get(at.array),
    { op: "object.non_null" },
    get(VALUE),
    { op: "call", funcIdx: d.append },
  ];
  const beforeEnd = (body: NeutralInstr[]): NeutralInstr[] => [
    get(index),
    get(at.array),
    denseArrayField(d, "size"),
    { op: "i32.lt_u" },
    ifEmpty(body),
  ];
  const atEnd = (body: NeutralInstr[]): NeutralInstr[] => [
    get(index),
    get(at.array),
    denseArrayField(d, "size"),
    { op: "i32.eq" },
    get(index),
    i32Const(LARGEST_DENSE_LENGTH),
    { op: "i32.lt_u" },
    { op: "i32.and" },
    ifEmpty(body),
  ];
  const arms: Record<IndexOperation, () => NeutralInstr[]> = {
    get: () => beforeEnd([...element, { op: "sequence.get", type: d.elementsTypeIdx }, { op: "return" }]),
    has: () => beforeEnd(answer(1)),
    set: () => [
      ...beforeEnd([...store, ...answer(1)]),
      // A Set behind the last element asks the prototypes for a setter or a read-only property first.
      ...atEnd([
        get(at.array),
        { op: "object.non_null" },
        { op: "call", funcIdx: d.indexFreeChain },
        ifEmpty([...append, ...answer(1)]),
      ]),
    ],
    create: () => [...beforeEnd([...store, { op: "return" }]), ...atEnd([...append, { op: "return" }])],
    // The last element goes and leaves the length. Deleting any other makes a hole, which is the general way's.
    delete: () =>
      beforeEnd([
        get(index),
        i32Const(1),
        { op: "i32.add" },
        get(at.array),
        denseArrayField(d, "size"),
        { op: "i32.eq" },
        ifEmpty([...dropLastElement(d, at, index), ...answer(1)]),
      ]),
  };
  return {
    locals: [...locals, { name: "index", type: { kind: "i32" } }],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...requireDense(d, [get(OBJECT), { op: "value.to_object" }], at),
          get(INDEX),
          { op: "i32.trunc_sat_f64_u" },
          set(index),
          ...arms[operation](),
        ],
      },
      ...fillingArms(operation, d, at, index, undefinedValue),
    ],
  };
}

/** The read of a hole of a dense or filling array, unless the elements are in the table. */
function readHole(
  d: DenseArrayOperations,
  array: readonly NeutralInstr[],
  undefinedValue: readonly NeutralInstr[],
): NeutralInstr[] {
  const isAbsent = (field: "elements" | "filling"): NeutralInstr[] => [
    ...array,
    denseArrayField(d, field),
    { op: "object.is_null" },
  ];
  return [
    ...isAbsent("elements"),
    ...isAbsent("filling"),
    { op: "i32.and" },
    miss,
    // The table can hold a property for a larger key, which is no element from 2 ** 32 - 1 on.
    get(INDEX),
    f64(LARGEST_DENSE_LENGTH),
    { op: "f64.lt" },
    { op: "i32.eqz" },
    miss,
    ...array,
    { op: "object.non_null" },
    { op: "call", funcIdx: d.indexFreeChain },
    ifEmpty([...undefinedValue, { op: "return" }]),
  ];
}

/** The same for an array that is filling, the write that begins to fill one, and the read of a hole of either. */
function fillingArms(
  operation: IndexOperation,
  d: DenseArrayOperations,
  { array, elements }: { readonly array: number; readonly elements: number },
  index: number,
  undefinedValue: readonly NeutralInstr[],
): NeutralInstr[] {
  const requireElement = requireFillingElement(d, { array, filling: elements, index }, [{ op: "br", depth: 1 }]);
  const arms: Partial<Record<IndexOperation, NeutralInstr[]>> = {
    get: [
      block([
        ...requireElement,
        get(elements),
        get(index),
        { op: "sequence.get", type: d.elementsTypeIdx },
        { op: "return" },
      ]),
      ...readHole(d, [get(array)], undefinedValue),
    ],
    has: [...requireElement, i32Const(1), { op: "return" }],
    set: [
      get(array),
      { op: "object.non_null" },
      get(index),
      get(VALUE),
      { op: "call", funcIdx: d.fill },
      ifEmpty([i32Const(1), { op: "return" }]),
    ],
  };
  const arm = arms[operation];
  if (!arm) return [];
  const object: NeutralInstr[] = [get(OBJECT), { op: "value.to_object" }];
  return [
    block([
      ...object,
      { op: "object.is", type: d.arrayTypeIdx },
      { op: "i32.eqz" },
      miss,
      get(INDEX),
      { op: "i32.trunc_sat_f64_u" },
      set(index),
      ...object,
      { op: "object.as", type: d.arrayTypeIdx },
      set(array),
      ...arm,
    ]),
  ];
}
