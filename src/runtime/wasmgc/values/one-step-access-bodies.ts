// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Reads and writes in one step, for the simplest objects alone: an own data property of an ordinary object, and the end
 * of a dense array without a hole there (`dense-array-bodies.ts`). Each answers null (an element read: undefined) where
 * it does not apply, before it has changed anything, and the caller goes the ordinary way. `index-operation-bodies.ts` reads an element at an index.
 */
import type { LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { unitInRange } from "./string-char-code-at-body.js";
import type { NativeStringLayout } from "./string-layouts.js";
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
  nullable,
  requireDense,
  writeDenseLength,
} from "./dense-array-bodies.js";
import { f64Const, i32Const, ifEmpty, localGet as get, localSet as set, localTee as tee, miss } from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";

type Definition = { locals: LocalDef[]; body: NeutralInstr[] };
export type ObjectOperands = Pick<
  BuiltinFunctionPrototypeOperands,
  "state" | "objectTypeIdx" | "entryTypeIdx" | "findOrdinary"
>;

const orMiss = (body: NeutralInstr[], missed: NeutralInstr[]): NeutralInstr[] => [
  { op: "block", blockType: { kind: "empty" }, body: [...body, { op: "return" }] },
  ...missed,
];
export const orNull = (body: NeutralInstr[]): NeutralInstr[] => orMiss(body, [{ op: "value.null" }]);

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

/** Consume a saved field value. Failure leaves the enclosing block before any observable read. */
export function denseTail(arrays: DenseArrayTypes, value: number, first: number): Definition {
  const { at, locals } = denseLocals(arrays, first);
  const length = at.elements + 1;
  return {
    locals: [...locals, { name: "length", type: { kind: "i32" } }],
    body: [...fullArray(arrays, [get(value)], at, length), ...lastElement(arrays, at.elements, length)],
  };
}

/** `(object, key) -> value`: the last element of the array in an own data property of an ordinary object. */
export function buildFieldTailRead(d: ObjectOperands, arrays: DenseArrayTypes): Definition {
  const field = ownFieldLocals(d);
  const tail = denseTail(arrays, 2, 2 + field.length);
  return { locals: [...field, ...tail.locals], body: orNull([...ownField(d, 2), ...tail.body]) };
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
export const buildPush = (d: DenseArrayOperations): Definition => buildInsert(d, () => []);

/** (#9718) `(array, value) -> length`: Array.prototype.unshift of one value. The others move up by one. */
export const buildUnshift = (d: DenseArrayOperations): Definition =>
  buildInsert(d, ({ array, elements }, length) => [
    // The append may have moved the elements to a larger sequence.
    get(array),
    denseArrayField(d, "elements"),
    tee(elements),
    i32Const(1),
    get(elements),
    i32Const(0),
    get(length),
    { op: "sequence.copy", to: d.elementsTypeIdx, from: d.elementsTypeIdx },
    get(elements),
    i32Const(0),
    get(1),
    { op: "sequence.set", type: d.elementsTypeIdx },
  ]);

/** The append of one value to a dense array without a hole, `move` it to its place, and the new length. */
function buildInsert(
  d: DenseArrayOperations,
  move: (at: { readonly array: number; readonly elements: number }, length: number) => NeutralInstr[],
): Definition {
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
      ...move(at, length),
      get(length),
      i32Const(1),
      { op: "i32.add" },
      { op: "integer.box" },
      { op: "value.from_object" },
    ]),
  };
}

/** (#9074) `(value) -> elements`: the sequence of a dense array. */
export function buildDenseElements(d: DenseArrayTypes): Definition {
  const { at, locals } = denseLocals(d, 1);
  return { locals, body: orNull([...requireDense(d, receiver, at), get(at.elements), { op: "value.from_object" }]) };
}

/**
 * (#9598) `(value, index: i32) -> element`: that of a dense array. (#10769) For anything else, a hole and an index outside
 * of it `missed`, which is undefined: null is an element like others.
 */
export function buildDenseElement(d: DenseArrayTypes, missed: NeutralInstr[]): Definition {
  const { at, locals } = denseLocals(d, 2);
  return {
    locals,
    body: orMiss(
      [
        ...requireDense(d, receiver, at),
        get(1),
        get(at.array),
        denseArrayField(d, "size"),
        { op: "i32.ge_u" },
        miss,
        get(at.elements),
        get(1),
        { op: "sequence.get", type: d.elementsTypeIdx },
      ],
      missed,
    ),
  };
}

/** (#9074) `(value) -> length: i32`: the length of a dense array, -1 for anything else. */
export function buildDenseLength(d: DenseArrayTypes): Definition {
  const { at, locals } = denseLocals(d, 1);
  const body: NeutralInstr[] = [...requireDense(d, receiver, at), get(at.array), ...denseLength(d), { op: "return" }];
  return { locals, body: [{ op: "block", blockType: { kind: "empty" }, body }, i32Const(-1)] };
}

/** The first argument is the dense storage, guarded by the caller. Even a
 * valid array index can exceed capacity after a length extension. */
function denseRead(d: DenseArrayTypes, read: NeutralInstr[], missing: NeutralInstr): Definition {
  const [elements, element] = [2, 3];
  return {
    locals: [
      { name: "elements", type: nullable(d.elementsTypeIdx) },
      { name: "element", type: { kind: "anyref" } },
    ],
    body: [
      get(1),
      ...receiver,
      { op: "object.as", type: d.elementsTypeIdx },
      tee(elements),
      { op: "sequence.length" },
      { op: "i32.lt_u" },
      ifEmpty([
        get(elements),
        get(1),
        { op: "sequence.get", type: d.elementsTypeIdx },
        { op: "value.to_object" },
        set(element),
        ...read,
      ]),
      missing,
    ],
  };
}

/** A flat single-unit string yields its unit. A different length cannot match
 * (-1). Holes, ropes and other values resume the ordinary loop (-2). */
export function buildDenseUnit(d: DenseArrayTypes, layout: NativeStringLayout): Definition {
  const element = 3,
    flat = 4;
  const type = layout.nativeStrTypeIdx;
  const probe = denseRead(
    d,
    [
      get(element),
      { op: "object.is", type },
      ifEmpty([
        get(element),
        { op: "object.as", type },
        tee(flat),
        { op: "record.get", type, field: 0 },
        i32Const(1),
        { op: "i32.ne" },
        ifEmpty([i32Const(-1), { op: "return" }]),
        ...unitInRange(layout, flat, false),
        { op: "return" },
      ]),
    ],
    i32Const(-2),
  );
  probe.locals.push({ name: "flat", type: nullable(type) });
  return probe;
}

/**
 * (#9074) `(elements, index: i32) -> f64`: the Number at an index of the sequence of {@link buildDenseElements}, NaN for
 * everything else, a hole and an index past the end among them.
 */
export function buildDenseNumber(d: DenseArrayTypes, boxedNumberTypeIdx: TypeHandle): Definition {
  const element = 3;
  const held = (type: TypeHandle, number: NeutralInstr[]): NeutralInstr[] => [
    get(element),
    { op: "object.is", type },
    ifEmpty([get(element), { op: "object.as", type }, ...number, { op: "return" }]),
  ];
  return denseRead(
    d,
    [
      ...held(SMALL_INTEGER, [{ op: "integer.unbox" }, { op: "f64.convert_i32_s" }]),
      ...held(boxedNumberTypeIdx, [{ op: "record.get", type: boxedNumberTypeIdx, field: 0 }]),
    ],
    f64Const(Number.NaN),
  );
}
