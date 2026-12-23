// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8580) Array.prototype's methods that answer a changed copy: toReversed (§23.1.3.33), toSpliced (§23.1.3.35) and
 * with (§23.1.3.39); toSorted stands with sort (`dynamic-array-sort.ts`). The copy is ArrayCreate's, whatever the
 * receiver's species, and owns every index: a hole of the receiver becomes the value its Get answers.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { STRING_ELEMENTS, arrayLikeReceiver, elementAt, lengthOfArrayLike } from "./dynamic-array-like.js";
import { splicing } from "./dynamic-array-splice.js";
import { indexLoop } from "./dynamic-index-loop.js";
import { createIndex } from "./dynamic-index-operations.js";
import { relativePosition, withinLength } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { operand, rangeErrorAnswer, realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, booleanOf, carried, difference, numberConst, sum } from "./dynamic-value-types.js";

/** A copying method: ToObject of the receiver and its length, then `copy` of the two. */
const copying =
  (method: string, copy: (b: ObjectStaticBuilders, call: BuiltinCall, object: IrValueId, length: IrValueId) => Arm) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const read =
      (object: IrValueId): Arm =>
      (r) => {
        const length = b.fresh();
        return [...lengthOfArrayLike(b, call.instr, object, length).instrs, ...copy(b, call, object, length)(r)];
      };
    return arrayLikeReceiver(b, call, method, STRING_ELEMENTS, read, result);
  };

/** Defines on `target` the value `valueAt` answers for each index from `from` before `to`, in order. */
const defineEach = (
  b: ObjectStaticBuilders,
  name: string,
  target: IrValueId,
  from: IrValueId,
  to: IrValueId,
  valueAt: (index: IrValueId) => Arm,
): IrInstr[] =>
  indexLoop(b, name, from, to, (index) => {
    const value = b.fresh();
    return [...valueAt(index)(value), createIndex(target, index, value)];
  });

/** ArrayCreate(`length`) into `array`: a RangeError past 2^32 - 1. */
const createArray = (length: IrValueId, array: IrValueId): IrInstr =>
  realmCall("js.object.create-array", [length], array);

export const arrayToReversed = copying("toReversed", (b, _call, object, length) => (r) => {
  const [zero, one, last] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    createArray(length, r),
    numberConst(0, zero),
    numberConst(1, one),
    difference(length, one, last),
    ...defineEach(b, "toReversed index", r, zero, length, (index) => (value) => {
      const from = b.fresh();
      return [difference(last, index, from), ...elementAt(b, object, from, value)];
    }),
  ];
});

/** The elements before `start`, the items, then the elements behind the skipped ones, under splice's own range. */
export const arrayToSpliced = copying(
  "toSpliced",
  (b, call, object, length) => (r) =>
    splicing(
      b,
      "toSpliced",
      call,
      length,
      ({ start, skip, items, end, firstPosition, given }) =>
        (array) => {
          const [zero, firstItem, afterItems] = [b.fresh(), b.fresh(), b.fresh()];
          const item = (value: IrValueId, position: IrValueId): IrInstr[] => {
            const index = b.fresh();
            return [sum(firstItem, position, index), createIndex(array, index, value)];
          };
          const behind =
            (index: IrValueId): Arm =>
            (value) => {
              const [kept, from] = [b.fresh(), b.fresh()];
              return [difference(index, items, kept), sum(kept, skip, from), ...elementAt(b, object, from, value)];
            };
          return [
            createArray(end, array),
            numberConst(0, zero),
            ...defineEach(
              b,
              "toSpliced index",
              array,
              zero,
              start,
              (index) => (value) => elementAt(b, object, index, value),
            ),
            difference(start, firstPosition, firstItem),
            ...given.each(item),
            sum(start, items, afterItems),
            ...defineEach(b, "toSpliced index behind", array, afterItems, end, behind),
          ];
        },
      r,
    ),
);

/** The copy with `value` at the relative position, which must lie within the receiver: else the RangeError. */
export const arrayWith = copying("with", (b, call, object, length) => (r) => {
  const { instr, args } = call;
  const [position, within] = [b.fresh(), b.fresh()];
  const replaced: Arm = (array) => {
    const zero = b.fresh();
    const replacement = operand(b, instr, args[1]);
    return [
      createArray(length, array),
      ...replacement.instrs,
      numberConst(0, zero),
      ...defineEach(b, "with index", array, zero, length, (index) => (value) => {
        const here = b.fresh();
        return [
          booleanOf("f64.eq", index, position, here),
          b.branch(
            here,
            (s) => [carried(replacement.value, s)],
            (s) => elementAt(b, object, index, s),
            value,
            CARRIER,
          ),
        ];
      }),
    ];
  };
  return [
    ...relativePosition(b, instr, args[0], length, position),
    ...withinLength(b, position, length, within),
    b.branch(
      within,
      replaced,
      (s) => rangeErrorAnswer(b, instr, "Array.prototype.with of an index outside the array", s),
      r,
      CARRIER,
    ),
  ];
});
