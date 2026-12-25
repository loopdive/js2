// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8098) %TypedArray.prototype%'s methods whose answer is a new TypedArray of the receiver's species
 * (TypedArraySpeciesCreate, `dynamic-typed-array-species.ts`), beside the others (`dynamic-typed-array-methods.ts`):
 * map and filter (callback methods over Array.prototype's visits, `dynamic-array-callback.ts`), slice and subarray
 * (after ValidateTypedArray of the receiver). Each element is written by Set, ToNumber first
 * (`setTypedArrayElement`). (#9198) toReversed and with answer a copy of the receiver's own element type, whatever its
 * species (TypedArrayCreateSameType, §23.2.4.3), as toSorted does beside sort (`dynamic-array-sort.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { selectInto, type Iteration } from "./dynamic-array-callback.js";
import { type CopyTarget, toReversedOf } from "./dynamic-array-copies.js";
import { arrayLength, requireInBounds, typedArrayElements } from "./dynamic-array-like.js";
import { indexLoop, readSlot } from "./dynamic-index-loop.js";
import { relativePosition, relativeRange, withinLength as liesWithin } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, realmCall } from "./dynamic-realm-calls.js";
import { elementConversion } from "./dynamic-typed-array-content.js";
import { allocated, copyElements, ofSameType, setTypedArrayElement, whereAny } from "./dynamic-typed-array-elements.js";
import { unlessFollowing, withinLength } from "./dynamic-typed-array-resize.js";
import { typedArraySpeciesCreate } from "./dynamic-typed-array-species.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";

/** %TypedArray%.prototype.map (§23.2.3.19): the new TypedArray of the length, then each element's answer Set. */
export const typedArrayMap: Iteration = (b, instr, v, length, result) => {
  const target = b.fresh();
  return [
    ...v.start,
    ...typedArraySpeciesCreate(b, instr, v.object, length, target),
    ...indexLoop(b, "map index", v.zero, length, (index) => {
      const [value, mapped] = [b.fresh(), b.fresh()];
      return [...v.call(index, value, mapped), ...setTypedArrayElement(b, instr, target, index, mapped)];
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
    ...typedArraySpeciesCreate(b, instr, v.object, count, target),
    ...copyElements(b, instr, "filter copy index", kept, [v.zero, count], target, v.zero),
    carried(target, result),
  ];
};

/**
 * %TypedArray%.prototype.slice (§23.2.3.26) of the validated receiver: the relative range, the new TypedArray of its
 * count, (#8168) the TypeError where a conversion left the receiver out of bounds and the count is not 0, then each
 * element of the range Set at its offset, (#8692) as many as a resized buffer leaves.
 */
export const typedArraySlice =
  (b: ObjectStaticBuilders, call: BuiltinCall): Arm =>
  (r) => {
    const {
      instr,
      receiver,
      args: [start, end],
    } = call;
    const [length, target, zero] = [b.fresh(), b.fresh(), b.fresh()];
    const range = relativeRange(b, instr, start, end, length);
    const left = withinLength(b, instr, receiver, range.to);
    return [
      realmCall("js.object.typed-array-count", [receiver], length),
      ...range.instrs,
      ...typedArraySpeciesCreate(b, instr, receiver, range.count, target),
      numberConst(0, zero),
      ...whereAny(b, range.count, requireInBounds(b, receiver)),
      ...left.instrs,
      ...copyElements(b, instr, "slice index", receiver, [range.from, left.end], target, zero),
      carried(target, r),
    ];
  };

/**
 * %TypedArray%.prototype.subarray (§23.2.3.29) of a TypedArray receiver: the relative range (over length 0 where it
 * is out of bounds, (#8168) as its buffer's view then throws), then the new TypedArray of the species on the
 * receiver's buffer, from the byte offset of the range's first element, of its count, (#8692) which a receiver that
 * follows its buffer's length leaves out where `end` is absent, so that the answer follows it too.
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

    return [
      realmCall("js.object.typed-array-buffer", [receiver], buffer),
      realmCall("js.object.typed-array-count", [receiver], length),
      ...range.instrs,
      realmCall("js.object.typed-array-byte-offset", [receiver, range.from], offset),
      b.intrinsic(instr, "js.number.box", [offset], boxedOffset),
      b.intrinsic(instr, "js.number.box", [range.count], boxedCount),
      ...unlessFollowing(b, call, end, {
        following: (s) => typedArraySpeciesCreate(b, instr, receiver, [buffer, boxedOffset], s),
        counted: (s) => typedArraySpeciesCreate(b, instr, receiver, [buffer, boxedOffset, boxedCount], s),
      })(r),
    ];
  };

const SAME_TYPE_COPY: CopyTarget = {
  create: (b, object, length) => ofSameType(b, object, allocated(length)),
  put: setTypedArrayElement,
};

/** %TypedArray%.prototype.toReversed (§23.2.3.32): Array.prototype's into a TypedArray. */
export const typedArrayToReversed = toReversedOf(typedArrayElements, SAME_TYPE_COPY);

/**
 * %TypedArray%.prototype.with (§23.2.3.36) of the validated receiver: the relative index and the element's value, both
 * converted before the RangeError of an index outside what the receiver holds by then, then the copy with that element.
 */
export const typedArrayWith =
  (b: ObjectStaticBuilders, call: BuiltinCall): Arm =>
  (r) => {
    const {
      instr,
      receiver,
      args: [index, value],
    } = call;
    const [length, position, current, within] = Array.from({ length: 4 }, b.fresh);
    const element = elementConversion(b, instr, receiver, value);
    const replaced: Arm = (copy) => {
      const [made, zero] = [b.fresh(), b.fresh()];
      return [
        ...ofSameType(b, receiver, allocated(length))(made),
        numberConst(0, zero),
        ...copyElements(b, instr, "with index", receiver, [zero, length], made, zero),
        element.write(position, made),
        carried(made, copy),
      ];
    };
    return [
      arrayLength(receiver, length),
      ...relativePosition(b, instr, index, length, position),
      ...element.instrs,
      arrayLength(receiver, current),
      ...liesWithin(b, position, current, within),
      b.branch(
        within,
        replaced,
        (s) => rangeErrorAnswer(b, instr, "%TypedArray%.prototype.with of an index outside the TypedArray", s),
        r,
        CARRIER,
      ),
    ];
  };
