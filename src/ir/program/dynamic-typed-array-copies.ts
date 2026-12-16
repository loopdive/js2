// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8098) %TypedArray.prototype%'s methods whose answer is a new TypedArray of the receiver's species
 * (TypedArraySpeciesCreate, `dynamic-typed-array-species.ts`), beside the others (`dynamic-typed-array-methods.ts`):
 * map and filter (callback methods over Array.prototype's visits, `dynamic-array-callback.ts`), slice and subarray
 * (after ValidateTypedArray of the receiver). Each element is written by Set, ToNumber first
 * (`setTypedArrayElement`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { selectInto, type Iteration } from "./dynamic-array-callback.js";
import { indexKey } from "./dynamic-array-like.js";
import { indexLoop, readSlot } from "./dynamic-index-loop.js";
import { relativeRange } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { fromBuffer, setTypedArrayElement } from "./dynamic-typed-array-elements.js";
import { typedArraySpeciesCreate, type Creation } from "./dynamic-typed-array-species.js";
import type { Arm } from "./dynamic-value-chains.js";
import { F64, carried } from "./dynamic-value-types.js";

/** A new TypedArray of `length` elements. */
const ofLength =
  (length: IrValueId): Creation =>
  (element) =>
  (r) => [realmCall("js.object.create-typed-array", [length, element], r)];

/** Get(`object`, ToString(`index`)) into `value`. */
function elementAt(b: ObjectStaticBuilders, object: IrValueId, index: IrValueId, value: IrValueId): IrInstr[] {
  const key = b.fresh();
  return [...indexKey(b, index, key), realmCall("js.object.get", [object, key, object], value)];
}

/**
 * Each element of `source` from `from` below `to`, Set on `target` at its index less `from`: the copy of slice and of
 * filter's kept values.
 */
function copyElements(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: string,
  source: IrValueId,
  [from, to]: readonly [IrValueId, IrValueId],
  target: IrValueId,
): IrInstr[] {
  return indexLoop(b, name, from, to, (index) => {
    const [value, at] = [b.fresh(), b.fresh()];
    return [
      ...elementAt(b, source, index, value),
      { kind: "binary", op: "f64.sub", lhs: index, rhs: from, result: at, resultType: F64 },
      ...setTypedArrayElement(b, instr, target, at, value),
    ];
  });
}

/** %TypedArray%.prototype.map (§23.2.3.19): the new TypedArray of the length, then each element's answer Set. */
export const typedArrayMap: Iteration = (b, instr, v, length, result) => {
  const target = b.fresh();
  return [
    ...v.start,
    ...typedArraySpeciesCreate(b, instr, v.object, ofLength(length), target),
    ...indexLoop(b, "map index", v.zero, length, (index) => {
      const [key, value, mapped] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        ...indexKey(b, index, key),
        ...v.call(index, key, value, mapped),
        ...setTypedArrayElement(b, instr, target, index, mapped),
      ];
    }),
    carried(target, result),
  ];
};

/**
 * %TypedArray%.prototype.filter (§23.2.3.10): the kept values first (Array.prototype.filter's selection into a list),
 * then the new TypedArray of their count, which reads the receiver's `constructor` after every callback, then each
 * kept value Set.
 */
export const typedArrayFilter: Iteration = (b, instr, v, length, result) => {
  const [kept, count, target] = [b.fresh(), b.fresh(), b.fresh()];
  const selection = selectInto(b, v, length, kept);
  return [
    ...v.start,
    realmCall("js.object.create-array", [v.zero], kept),
    ...selection.instrs,
    readSlot(selection.next, count),
    ...typedArraySpeciesCreate(b, instr, v.object, ofLength(count), target),
    ...copyElements(b, instr, "filter copy index", kept, [v.zero, count], target),
    carried(target, result),
  ];
};

/**
 * %TypedArray%.prototype.slice (§23.2.3.26) of the validated receiver: the relative range, the new TypedArray of its
 * count, then each element of the range Set at its offset.
 */
export const typedArraySlice =
  (b: ObjectStaticBuilders, call: BuiltinCall): Arm =>
  (r) => {
    const {
      instr,
      receiver,
      args: [start, end],
    } = call;
    const [length, target] = [b.fresh(), b.fresh()];
    const range = relativeRange(b, instr, start, end, length);
    return [
      realmCall("js.object.typed-array-count", [receiver], length),
      ...range.instrs,
      ...typedArraySpeciesCreate(b, instr, receiver, ofLength(range.count), target),
      ...copyElements(b, instr, "slice index", receiver, [range.from, range.to], target),
      carried(target, r),
    ];
  };

/**
 * %TypedArray%.prototype.subarray (§23.2.3.29) of the validated receiver: the relative range, then the new TypedArray
 * of the species on the receiver's buffer, from the byte offset of the range's first element, of its count.
 */
export const typedArraySubarray =
  (b: ObjectStaticBuilders, call: BuiltinCall): Arm =>
  (r) => {
    const {
      instr,
      receiver,
      args: [begin, end],
    } = call;
    const [buffer, length, offset, boxedOffset, boxedCount] = Array.from({ length: 5 }, b.fresh);
    const range = relativeRange(b, instr, begin, end, length);
    const view: Creation = (element) => (s) => fromBuffer(b, instr, element, [buffer, boxedOffset, boxedCount], s);
    return [
      realmCall("js.object.typed-array-buffer", [receiver], buffer),
      realmCall("js.object.typed-array-count", [receiver], length),
      ...range.instrs,
      realmCall("js.object.typed-array-byte-offset", [receiver, range.from], offset),
      b.intrinsic(instr, "js.number.box", [offset], boxedOffset),
      b.intrinsic(instr, "js.number.box", [range.count], boxedCount),
      ...typedArraySpeciesCreate(b, instr, receiver, view, r),
    ];
  };
