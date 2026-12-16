// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  arrayLikeReceiver,
  deleteOrThrow,
  indexKey,
  lengthOfArrayLike,
  presentElement,
  setOrThrow,
  stringMutation,
} from "./dynamic-array-like.js";
import { indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { isStringObject } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";
import type { Arm } from "./dynamic-value-chains.js";

const METHOD = "reverse";

/**
 * (#8056) Array.prototype.reverse (§23.1.3.26): each pair of indices from the ends inwards, below the middle, swaps
 * what it holds: present elements are exchanged, and an element whose partner is a hole moves into it.
 */
export function arrayReverse(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  /** Steps 7.c–l for the pair at `lower` and `last − lower`, in the spec's order of HasProperty and Get. */
  const swap = (object: IrValueId, last: IrValueId) => (lower: IrValueId) => {
    const [upper, lowerKey, upperKey] = [b.fresh(), b.fresh(), b.fresh()];
    const set = (key: IrValueId, value: IrValueId) => setOrThrow(b, METHOD, object, key, value);
    const remove = (key: IrValueId) => deleteOrThrow(b, METHOD, object, key);
    return [
      { kind: "binary", op: "f64.sub", lhs: last, rhs: lower, result: upper, resultType: F64 },
      ...indexKey(b, lower, lowerKey),
      ...indexKey(b, upper, upperKey),
      ...presentElement(
        b,
        object,
        lowerKey,
        (lowerValue) =>
          presentElement(
            b,
            object,
            upperKey,
            (upperValue) => [...set(lowerKey, upperValue), ...set(upperKey, lowerValue)],
            [...remove(lowerKey), ...set(upperKey, lowerValue)],
          ),
        presentElement(b, object, upperKey, (upperValue) => [...set(lowerKey, upperValue), ...remove(upperKey)]),
      ),
    ] satisfies IrInstr[];
  };
  const reverse = (object: IrValueId) => (r: IrValueId) => {
    const [length, one, two, last, half, middle, zero] = Array.from({ length: 7 }, b.fresh);
    const swapped: Arm = (s) => [
      numberConst(2, two),
      { kind: "binary", op: "f64.div", lhs: length, rhs: two, result: half, resultType: F64 },
      { kind: "unary", op: "f64.floor", rand: half, result: middle, resultType: F64 },
      numberConst(1, one),
      { kind: "binary", op: "f64.sub", lhs: length, rhs: one, result: last, resultType: F64 },
      numberConst(0, zero),
      ...indexLoop(b, `${METHOD} lower index`, zero, middle, swap(object, last)),
      carried(object, s),
    ];
    return [
      ...lengthOfArrayLike(b, instr, object, length).instrs,
      ...unlessLongString(b, instr, object, length, swapped)(r),
    ] satisfies IrInstr[];
  };
  return arrayLikeReceiver(b, call, METHOD, undefined, reverse, result);
}

/**
 * `swapped` of `object`, except a String object of `length` at least 2: its first Set (step 7.h) fails on a
 * non-writable character, the TypeError ({@link stringMutation}); a shorter one has no pair to swap.
 */
function unlessLongString(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  length: IrValueId,
  swapped: Arm,
): Arm {
  if (!b.program.objects.mayHoldStringObjects) return swapped;
  return (r) => {
    const [two, pairs, long] = [b.fresh(), b.fresh(), b.fresh()];
    const stringObject = isStringObject(b, instr, object);
    return [
      ...stringObject.instrs,
      numberConst(2, two),
      { kind: "binary", op: "f64.ge", lhs: length, rhs: two, result: pairs, resultType: BOOLEAN },
      { kind: "binary", op: "i32.and", lhs: stringObject.string, rhs: pairs, result: long, resultType: BOOLEAN },
      b.branch(long, stringMutation(b, instr, METHOD), swapped, r, CARRIER),
    ];
  };
}
