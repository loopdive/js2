// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Reads and writes in one step, for the simplest objects alone: an own data property of an ordinary object, and the end
 * of a dense array without a hole there (`dense-array-bodies.ts`). Each answers null where it does not apply, before it
 * has changed anything, and the caller goes the ordinary way. `index-operation-bodies.ts` reads an element at an index.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import {
  denseArrayField,
  type DenseArrayOperations,
  type DenseArrayTypes,
  denseLength,
  denseLocals,
  dropLastElement,
  LARGEST_DENSE_LENGTH,
  requireDense,
  writeDenseLength,
} from "./dense-array-bodies.js";
import { i32Const, localGet as get, localSet as set, localTee as tee } from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";

type Definition = { locals: LocalDef[]; body: NeutralInstr[] };
export type ObjectOperands = Pick<
  BuiltinFunctionPrototypeOperands,
  "state" | "objectTypeIdx" | "entryTypeIdx" | "findOrdinary"
>;

const miss: NeutralInstr = { op: "br_if", depth: 0 };
/** What `body` leaves on the stack, or `otherwise` where it branches out. */
export const orElse = (body: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr[] => [
  { op: "block", blockType: { kind: "empty" }, body: [...body, { op: "return" }] },
  ...otherwise,
];
export const orNull = (body: NeutralInstr[]): NeutralInstr[] => orElse(body, [{ op: "value.null" }]);

/** The value of the own data property `key` of the unmarked ordinary object in parameter 0, into the anyref `value`. */
export const ownFieldLocals = (d: ObjectOperands): LocalDef[] => [
  { name: "value", type: { kind: "anyref" } },
  { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
  { name: "object", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
];
export function ownField(d: ObjectOperands, value: number): NeutralInstr[] {
  const [entry, object] = [value + 1, value + 2];
  return [
    { op: "global.get", index: d.state },
    i32Const(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    get(0),
    { op: "value.to_object" },
    tee(value),
    { op: "object.is", type: d.objectTypeIdx },
    { op: "i32.eqz" },
    miss,
    get(value),
    { op: "object.as", type: d.objectTypeIdx },
    // One saved receiver: where the caller knows its layout, `receiverHelperSites` finds the lookup by it.
    tee(object),
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
    miss,
    get(object),
    { op: "object.non_null" },
    get(1),
    { op: "call", funcIdx: d.findOrdinary },
    tee(entry),
    { op: "object.is_null" },
    miss,
    ...maskOwnDataEntryFlags(d.entryTypeIdx, entry),
    miss,
    get(entry),
    { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
    set(value),
  ];
}

/** `(object, key) -> value`: an own data property of an ordinary object. */
export const buildFieldRead = (d: ObjectOperands): Definition => ({
  locals: ownFieldLocals(d),
  body: orNull([...ownField(d, 2), get(2), { op: "value.from_object" }]),
});

/** The dense array that `object` pushes has no hole at its end: its length, also the element count, goes to `length`. */
export const fullArray = (
  d: DenseArrayTypes,
  object: readonly NeutralInstr[],
  at: { readonly array: number; readonly elements: number },
  length: number,
): NeutralInstr[] => [
  ...requireDense(d, object, at),
  get(at.array),
  denseArrayField(d, "size"),
  tee(length),
  get(at.array),
  ...denseLength(d),
  { op: "i32.ne" },
  miss,
];
const lastIndex = (length: number): NeutralInstr[] => [get(length), i32Const(1), { op: "i32.sub" }];
const lastElement = (d: DenseArrayTypes, elements: number, length: number): NeutralInstr[] => [
  get(length),
  { op: "i32.eqz" },
  miss,
  get(elements),
  ...lastIndex(length),
  { op: "sequence.get", type: d.elementsTypeIdx },
];

/** `(object, key) -> value`: the last element of the array in an own data property of an ordinary object. */
export function buildFieldTailRead(d: ObjectOperands, arrays: DenseArrayTypes): Definition {
  const field = ownFieldLocals(d);
  const { at, locals } = denseLocals(arrays, 2 + field.length);
  const length = at.elements + 1;
  return {
    locals: [...field, ...locals, { name: "length", type: { kind: "i32" } }],
    body: orNull([
      ...ownField(d, 2),
      ...fullArray(arrays, [get(2)], at, length),
      ...lastElement(arrays, at.elements, length),
    ]),
  };
}

const receiver: NeutralInstr[] = [get(0), { op: "value.to_object" }];

/** `(array) -> element`: Array.prototype.pop. A null element is a miss, as the answer could not tell it from one. */
export function buildPop(d: DenseArrayTypes): Definition {
  const { at, locals } = denseLocals(d, 1);
  const [length, element] = [at.elements + 1, at.elements + 2];
  return {
    locals: [...locals, { name: "length", type: { kind: "i32" } }, { name: "element", type: { kind: "externref" } }],
    body: orNull([
      ...fullArray(d, receiver, at, length),
      ...lastElement(d, at.elements, length),
      tee(element),
      { op: "object.is_null" },
      miss,
      ...lastIndex(length),
      set(length),
      ...dropLastElement(d, at, length),
      ...writeDenseLength(d, at.array, [get(length)]),
      get(element),
    ]),
  };
}

/**
 * (#8512) `(array) -> element`: Array.prototype.shift. The other elements move down by one, and none of them is a hole.
 * A null element is a miss, as for {@link buildPop}.
 */
export function buildShift(d: DenseArrayTypes): Definition {
  const { at, locals } = denseLocals(d, 1);
  const [length, element] = [at.elements + 1, at.elements + 2];
  return {
    locals: [...locals, { name: "length", type: { kind: "i32" } }, { name: "element", type: { kind: "externref" } }],
    body: orNull([
      ...fullArray(d, receiver, at, length),
      get(length),
      { op: "i32.eqz" },
      miss,
      get(at.elements),
      i32Const(0),
      { op: "sequence.get", type: d.elementsTypeIdx },
      tee(element),
      { op: "object.is_null" },
      miss,
      ...lastIndex(length),
      set(length),
      get(at.elements),
      i32Const(0),
      get(at.elements),
      i32Const(1),
      get(length),
      { op: "sequence.copy", to: d.elementsTypeIdx, from: d.elementsTypeIdx },
      ...dropLastElement(d, at, length),
      ...writeDenseLength(d, at.array, [get(length)]),
      get(element),
    ]),
  };
}

/** `(array, value) -> length`: Array.prototype.push of one value, whose Set meets no inherited property. */
export function buildPush(d: DenseArrayOperations): Definition {
  const { at, locals } = denseLocals(d, 2);
  const length = at.elements + 1;
  const array: NeutralInstr[] = [get(at.array), { op: "object.non_null" }];
  return {
    locals: [...locals, { name: "length", type: { kind: "i32" } }],
    body: orNull([
      ...fullArray(d, receiver, at, length),
      get(length),
      i32Const(LARGEST_DENSE_LENGTH),
      { op: "i32.ge_u" },
      miss,
      ...array,
      { op: "call", funcIdx: d.indexFreeChain },
      { op: "i32.eqz" },
      miss,
      ...array,
      get(1),
      { op: "call", funcIdx: d.append },
      get(length),
      i32Const(1),
      { op: "i32.add" },
      { op: "integer.box" },
      { op: "value.from_object" },
    ]),
  };
}
