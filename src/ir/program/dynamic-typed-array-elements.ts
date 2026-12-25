// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8098) The steps on one TypedArray that the constructors (`dynamic-typed-array.ts`), the statics and the
 * prototype's methods share, below all of them: a new TypedArray of a length or a view on a buffer, the element type
 * of a realm TypedArray constructor, the Set of one element and (#8120) the copy of a range of elements.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { getIndex } from "./dynamic-index-operations.js";
import { toIndex, unlessUndefined } from "./dynamic-buffer.js";
import { indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { elementConversion, ELEMENT_CONSTRUCTORS, heldElementConstructors } from "./dynamic-typed-array-content.js";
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
 * plus `at`, in order: the copy of the constructor's array-like source, of slice and filter, and (#8120) of set's.
 */
export function copyElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: string,
  source: IrValueId,
  [from, to]: readonly [IrValueId, IrValueId],
  target: IrValueId,
  at: IrValueId,
): IrInstr[] {
  const shift = b.fresh();
  return [
    { kind: "binary", op: "f64.sub", lhs: at, rhs: from, result: shift, resultType: F64 },
    ...indexLoop(b, name, from, to, (index) => {
      const [value, written] = [b.fresh(), b.fresh()];
      return [
        ...getIndex(b, source, index, value),
        { kind: "binary", op: "f64.add", lhs: index, rhs: shift, result: written, resultType: F64 },
        ...setTypedArrayElement(b, instr, target, written, value),
      ];
    }),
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
 * (#8120) {@link copyElements} of the TypedArray `source` through a new TypedArray that takes the range first, as
 * `source` and `target` may share a buffer: SetTypedArrayFromTypedArray's clone of the source (§23.2.3.26.1) and
 * copyWithin's overlapping move (§23.2.3.6). No program code runs between the two copies, so the clone is
 * unobservable. Where both have one element type the copy is of the two ranges' bytes, which keeps each element's bit
 * pattern (a NaN's payload), as both steps require.
 */
export function copyThroughClone(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: string,
  source: IrValueId,
  [from, to]: readonly [IrValueId, IrValueId],
  target: IrValueId,
  at: IrValueId,
): IrInstr[] {
  const [element, targetElement, same, count, last, zero, uint8] = Array.from({ length: 7 }, b.fresh);
  const [sourceBytes, targetBytes] = [byteView(b, source, [from, to], uint8), byteView(b, target, [at, last], uint8)];
  return [
    realmCall("js.object.typed-array-element", [source], element),
    realmCall("js.object.typed-array-element", [target], targetElement),
    { kind: "binary", op: "i32.eq", lhs: element, rhs: targetElement, result: same, resultType: BOOLEAN },
    statementIf(
      same,
      [
        { kind: "binary", op: "f64.sub", lhs: to, rhs: from, result: count, resultType: F64 },
        { kind: "binary", op: "f64.add", lhs: at, rhs: count, result: last, resultType: F64 },
        i32Const(ELEMENT_CONSTRUCTORS.indexOf("Uint8Array"), uint8),
        numberConst(0, zero),
        ...sourceBytes.instrs,
        ...targetBytes.instrs,
        ...viaClone(
          b,
          instr,
          `${name} byte`,
          [sourceBytes.view, uint8],
          [zero, sourceBytes.count],
          targetBytes.view,
          zero,
        ),
      ],
      viaClone(b, instr, name, [source, element], [from, to], target, at),
    ),
  ];
}

/** {@link copyThroughClone}'s two copies, through a new TypedArray of the source's element type `element`. */
function viaClone(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: string,
  [source, element]: readonly [IrValueId, IrValueId],
  [from, to]: readonly [IrValueId, IrValueId],
  target: IrValueId,
  at: IrValueId,
): IrInstr[] {
  const [count, clone, zero] = Array.from({ length: 3 }, b.fresh);
  return [
    { kind: "binary", op: "f64.sub", lhs: to, rhs: from, result: count, resultType: F64 },
    ...allocated(count)(element)(clone),
    numberConst(0, zero),
    ...copyElements(b, instr, `${name} clone index`, source, [from, to], clone, zero),
    ...copyElements(b, instr, name, clone, [zero, count], target, at),
  ];
}

/** A Uint8 view (`uint8`, the element type) of the bytes of the TypedArray's elements from `from` below `to`. */
function byteView(b: ObjectStaticBuilders, typedArray: IrValueId, [from, to]: readonly IrValueId[], uint8: IrValueId) {
  const [buffer, start, end, count, view] = Array.from({ length: 5 }, b.fresh);
  return {
    view,
    count,
    instrs: [
      realmCall("js.object.typed-array-buffer", [typedArray], buffer),
      realmCall("js.object.typed-array-byte-offset", [typedArray, from!], start),
      realmCall("js.object.typed-array-byte-offset", [typedArray, to!], end),
      { kind: "binary", op: "f64.sub", lhs: end, rhs: start, result: count, resultType: F64 },
      realmCall("js.object.create-typed-array-view", [buffer, start, uint8], view),
      realmCall("js.object.typed-array-length", [view, count]),
    ] satisfies IrInstr[],
  };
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
