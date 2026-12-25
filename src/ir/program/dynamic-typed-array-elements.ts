// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8098) The steps on one TypedArray that the constructors (`dynamic-typed-array.ts`), the statics and the
 * prototype's methods share, below all of them: a new TypedArray of a length or a view on a buffer, the element type
 * of a realm TypedArray constructor, the Set of one element and (#8120) the copy of a range of elements.
 */
import { TYPED_ARRAY_COPY_END } from "../../runtime/contracts/realm-buffer-family.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { getIndex } from "./dynamic-index-operations.js";
import { toIndex, unlessUndefined } from "./dynamic-buffer.js";
import { indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { elementConversion, heldElementConstructors } from "./dynamic-typed-array-content.js";
import { I32, i32Const, type Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";

/** The new TypedArray of the element type `element` (an i32, as `js.object.create-typed-array` takes it). */
export type Creation = (element: IrValueId) => Arm;

/** AllocateTypedArray (§23.2.5.1.1) of the Number `length` elements. */
export const allocated =
  (length: IrValueId): Creation =>
  (element) =>
  (r) => [realmCall("js.object.create-typed-array", [length, element], r)];

/** `create`'s TypedArray of the element type of the TypedArray `exemplar`. */
export const ofSameType =
  (b: ObjectStaticBuilders, exemplar: IrValueId, create: Creation): Arm =>
  (r) => {
    const element = b.fresh();
    return [realmCall("js.object.typed-array-element", [exemplar], element), ...create(element)(r)];
  };

/** InitializeTypedArrayFromArrayBuffer (§23.2.5.1.3): a view of `element` on the realm ArrayBuffer `buffer`. */
export function fromBuffer(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  element: IrValueId,
  [buffer, byteOffset, length]: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const [offset, view, toEnd] = [b.fresh(), b.fresh(), b.fresh()];
  const window = (count: IrValueId) => realmCall("js.object.typed-array-length", [view, count]);
  return [
    ...toIndex(b, instr, byteOffset, offset),
    realmCall("js.object.create-typed-array-view", [buffer!, offset, element], view),
    ...unlessUndefined(
      b,
      instr,
      length,
      () => {
        const count = b.fresh();
        return [...toIndex(b, instr, length, count), window(count)];
      },
      [numberConst(NaN, toEnd), window(toEnd)],
    ),
    carried(view, result),
  ];
}

/**
 * (#8098) Set(`target`, ToString(`index`), `value`, true) of the TypedArray `target` at an integral `index`
 * (IntegerIndexedElementSet, §10.4.5.16): the conversion of `value`, then the element write, nothing past its
 * elements.
 */
export function setTypedArrayElement(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  index: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const element = elementConversion(b, instr, target, value);
  return [...element.instrs, element.write(index)];
}

/**
 * Each element of `source` from `from` below `to`, Get then Set on the TypedArray `target` at its index less `from`
 * plus `at`, in order: the copy of the constructors, of slice and filter, and (#8120) of set's array-like. (#9475) Any
 * `source` may turn out to be a TypedArray, so the bytes are tried first.
 */
export function copyElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: string,
  source: IrValueId,
  range: readonly [IrValueId, IrValueId],
  target: IrValueId,
  at: IrValueId,
): IrInstr[] {
  const [shift, copied] = [b.fresh(), b.fresh()];
  const oneByOne = indexLoop(b, name, ...range, (index) => {
    const [value, written] = [b.fresh(), b.fresh()];
    return [
      ...getIndex(b, source, index, value),
      { kind: "binary", op: "f64.add", lhs: index, rhs: shift, result: written, resultType: F64 },
      ...setTypedArrayElement(b, instr, target, written, value),
    ];
  });
  return [
    { kind: "binary", op: "f64.sub", lhs: at, rhs: range[0], result: shift, resultType: F64 },
    ...copyBytes(b, "count", source, range, target, shift, copied),
    statementIf(copied, [], oneByOne),
  ];
}

/**
 * (#9475) The elements of `source` in the range as one copy of bytes to their index plus `shift` in `target`, which
 * keeps the bits of a NaN. `copied` is 0, with nothing done, where the two are no TypedArrays of one element type, one
 * of them has not all of the places, there are none, or a `count` begins inside the source and would read what it wrote.
 */
export function copyBytes(
  b: ObjectStaticBuilders,
  end: "count" | "count of a clone",
  source: IrValueId,
  [from, to]: readonly [IrValueId, IrValueId],
  target: IrValueId,
  shift: IrValueId,
  copied: IrValueId,
): IrInstr[] {
  const [zero, kindOfEnd] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, zero),
    i32Const(TYPED_ARRAY_COPY_END[end], kindOfEnd),
    realmCall("js.object.typed-array-copy", [target, source, shift, zero, from, to, kindOfEnd], copied),
  ];
}

/** (#8571) `steps` where the Number `count` of elements to copy is above 0. */
export function whereAny(b: ObjectStaticBuilders, count: IrValueId, steps: IrInstr[]): IrInstr[] {
  const [none, any] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, none),
    { kind: "binary", op: "f64.gt", lhs: count, rhs: none, result: any, resultType: BOOLEAN },
    statementIf(any, steps),
  ];
}

/**
 * (#8120) SetTypedArrayFromTypedArray (§23.2.3.26.1): the first `count` elements of the TypedArray `source` to `at` in
 * `target`. Both have all of these places, and may share a buffer. Other element types go through a clone of the source,
 * which no program code can observe.
 */
export function copyTypedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  source: IrValueId,
  count: IrValueId,
  target: IrValueId,
  at: IrValueId,
): IrInstr[] {
  const [zero, clone, copied] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    numberConst(0, zero),
    ...copyBytes(b, "count of a clone", source, [zero, count], target, at, copied),
    statementIf(
      copied,
      [],
      [
        ...ofSameType(b, source, allocated(count))(clone),
        ...copyElements(b, instr, "set clone index", source, [zero, count], clone, zero),
        ...copyElements(b, instr, "set index", clone, [zero, count], target, at),
      ],
    ),
  ];
}

/**
 * The element type of the TypedArray constructor the value `callee` is (an i32, -1 for any other value) and, as a
 * Boolean, whether it is one.
 */
export function realmElementOf(b: ObjectStaticBuilders, instr: IrInstr, callee: IrValueId) {
  const [element, none, found] = [b.fresh(), b.fresh(), b.fresh()];
  return {
    element,
    found,
    instrs: [
      ...typedArrayElementOf(b, instr, callee, element),
      i32Const(-1, none),
      { kind: "binary", op: "i32.ne", lhs: element, rhs: none, result: found, resultType: BOOLEAN },
    ] satisfies IrInstr[],
  };
}

/** {@link realmElementOf}'s element type. */
function typedArrayElementOf(b: ObjectStaticBuilders, instr: IrInstr, callee: IrValueId, result: IrValueId): IrInstr[] {
  return heldElementConstructors(b.program).reduceRight<Arm>(
    (otherwise, name, element) => (r) => {
      const [ctor, same] = [b.fresh(), b.fresh()];
      return [
        ...b.realmIntrinsic(`%${name}%`, ctor),
        b.intrinsic(instr, "js.value.strict_eq", [callee, ctor], same),
        b.branch(same, (s) => [i32Const(element, s)], otherwise, r, I32),
      ];
    },
    (r) => [i32Const(-1, r)],
  )(result);
}
