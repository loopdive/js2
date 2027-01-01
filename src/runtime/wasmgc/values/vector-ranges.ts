// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8537) The array methods that move whole elements of a vector `{ length, data }`. A hole is an element like any
// other here: `slice` copies it, `reverse` moves it, as JavaScript does.

import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  clampToLength,
  i32Const,
  localGet,
  localSet,
  localSlotTable,
  localTee,
  whileLoopInstrs,
} from "./emit-idioms.js";

export interface VectorTypeIndices {
  readonly carrierTypeIndex: number;
  readonly arrayTypeIndex: number;
}

const I32: ValType = { kind: "i32" };
const LENGTH = 0;
const DATA = 1;

const field = (types: VectorTypeIndices, vector: number, index: number): NeutralInstr[] => [
  localGet(vector),
  { op: "record.get", type: types.carrierTypeIndex, field: index },
];

/** `count = max(0, end - start)`. */
const countInto = (count: number, start: number, end: number): NeutralInstr[] => [
  localGet(end),
  localGet(start),
  { op: "i32.sub" },
  localSet(count),
  ...clampToLength(count, end),
  localSet(count),
];

/**
 * (#8666) `(vector, value) -> i32`: `value` behind the last element if the vector has room for it, and whether it had.
 * Small, so that an engine puts it in place of the call: growing is left to the caller.
 */
export function vectorAppendBody(types: VectorTypeIndices): NeutralFunction {
  const [vector, value] = [0, 1];
  const { at, locals } = localSlotTable(2, { length: { name: "$length", type: I32 } });
  return {
    locals,
    body: [
      ...field(types, vector, LENGTH),
      localTee(at.length),
      ...field(types, vector, DATA),
      { op: "sequence.length" },
      { op: "i32.ge_u" },
      { op: "if", blockType: { kind: "empty" }, then: [i32Const(0), { op: "return" }] },
      ...field(types, vector, DATA),
      localGet(at.length),
      localGet(value),
      { op: "sequence.set", type: types.arrayTypeIndex },
      localGet(vector),
      localGet(at.length),
      i32Const(1),
      { op: "i32.add" },
      { op: "record.set", type: types.carrierTypeIndex, field: LENGTH },
      i32Const(1),
    ],
  };
}

/** `(…, length) -> vector`, whose data `data` makes from the parameters. */
const newVectorBody = (types: VectorTypeIndices, length: number, data: readonly NeutralInstr[]): NeutralFunction => ({
  locals: [],
  body: [localGet(length), ...data, { op: "record.new", type: types.carrierTypeIndex }],
});

/** (#9091) `(length) -> vector`: that many zeros. */
export const typedVectorBody = (types: VectorTypeIndices): NeutralFunction =>
  newVectorBody(types, 0, [localGet(0), { op: "sequence.new_default", type: types.arrayTypeIndex }]);

/** (#10959) `(value, length) -> vector`: that many times the value. */
export const filledVectorBody = (types: VectorTypeIndices): NeutralFunction =>
  newVectorBody(types, 1, [localGet(0), localGet(1), { op: "sequence.new", type: types.arrayTypeIndex }]);

/** `(vector, start, end) -> vector`: a new one of the elements in `[start, end)`; both lie in `[0, length]`. */
export function vectorSliceBody(types: VectorTypeIndices): NeutralFunction {
  const [vector, start, end] = [0, 1, 2];
  const { at, locals } = localSlotTable(3, {
    count: { name: "$count", type: I32 },
    data: { name: "$data", type: { kind: "ref_null", typeIdx: types.arrayTypeIndex } },
  });
  return {
    locals,
    body: [
      ...countInto(at.count, start, end),
      localGet(at.count),
      { op: "sequence.new_default", type: types.arrayTypeIndex },
      localSet(at.data),
      localGet(at.data),
      i32Const(0),
      ...field(types, vector, DATA),
      localGet(start),
      localGet(at.count),
      { op: "sequence.copy", to: types.arrayTypeIndex, from: types.arrayTypeIndex },
      localGet(at.count),
      localGet(at.data),
      { op: "object.non_null" },
      { op: "record.new", type: types.carrierTypeIndex },
    ],
  };
}

/** `(vector, value, start, end)`: `value` into the elements in `[start, end)`; both lie in `[0, length]`. */
export function vectorFillBody(types: VectorTypeIndices): NeutralFunction {
  const [vector, value, start, end] = [0, 1, 2, 3];
  const { at, locals } = localSlotTable(4, { count: { name: "$count", type: I32 } });
  return {
    locals,
    body: [
      ...countInto(at.count, start, end),
      ...field(types, vector, DATA),
      localGet(start),
      localGet(value),
      localGet(at.count),
      { op: "sequence.fill", type: types.arrayTypeIndex },
    ],
  };
}

/** `(vector)`: its elements in the opposite order, in place. */
export function vectorReverseBody(types: VectorTypeIndices, element: ValType): NeutralFunction {
  const vector = 0;
  const { at, locals } = localSlotTable(1, {
    data: { name: "$data", type: { kind: "ref_null", typeIdx: types.arrayTypeIndex } },
    low: { name: "$low", type: I32 },
    high: { name: "$high", type: I32 },
    kept: { name: "$kept", type: element },
  });
  const read = (index: number): NeutralInstr[] => [
    localGet(at.data),
    localGet(index),
    { op: "sequence.get", type: types.arrayTypeIndex },
  ];
  const step = (index: number, by: number): NeutralInstr[] => [
    localGet(index),
    i32Const(by),
    { op: "i32.add" },
    localSet(index),
  ];
  return {
    locals,
    body: [
      ...field(types, vector, DATA),
      localSet(at.data),
      ...field(types, vector, LENGTH),
      localSet(at.high),
      ...whileLoopInstrs<NeutralInstr>([
        ...step(at.high, -1),
        localGet(at.low),
        localGet(at.high),
        { op: "i32.ge_s" },
        { op: "br_if", depth: 1 },
        ...read(at.low),
        localSet(at.kept),
        localGet(at.data),
        localGet(at.low),
        ...read(at.high),
        { op: "sequence.set", type: types.arrayTypeIndex },
        localGet(at.data),
        localGet(at.high),
        localGet(at.kept),
        { op: "sequence.set", type: types.arrayTypeIndex },
        ...step(at.low, 1),
      ]),
    ],
  };
}
