// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8512) Array.prototype.shift and unshift: the methods that move every element of an array-like by a distance. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  arrayLikeReceiver,
  deleteOrThrow,
  lengthOfArrayLike,
  presentElement,
  setLength,
  setOrThrow,
  stringMutation,
  unlessAnsweredByRealm,
  wherePositive,
} from "./dynamic-array-like.js";
import { insertArguments, insertOne } from "./dynamic-array-push.js";
import { DOWN, descending, indexLoop } from "./dynamic-index-loop.js";
import { getIndex } from "./dynamic-index-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BOOLEAN, difference, numberConst, statementIf, sum } from "./dynamic-value-types.js";

/** Moves the element of `object` at the index `from` to `to`; a hole moves as the deletion of what `to` held. */
export function moveElement(
  b: ObjectStaticBuilders,
  method: string,
  object: IrValueId,
  from: IrValueId,
  to: IrValueId,
): IrInstr[] {
  return presentElement(
    b,
    object,
    from,
    (value) => setOrThrow(b, method, object, to, value),
    deleteOrThrow(b, method, object, to),
  );
}

/**
 * Array.prototype.shift (§23.1.3.27) reads the first element, moves the others down by one, deletes the last index and
 * Sets `length`, which it also does for an empty receiver.
 */
export function arrayShift(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const shift =
    (object: IrValueId) =>
    (r: IrValueId): IrInstr[] => {
      const length = b.fresh();
      const read = lengthOfArrayLike(b, instr, object, length);
      return [
        ...read.instrs,
        ...wherePositive(
          b,
          length,
          (first) => {
            const [zero, one, last] = Array.from({ length: 3 }, b.fresh);
            return [
              numberConst(0, zero),
              ...getIndex(b, object, zero, first),
              numberConst(1, one),
              difference(length, one, last),
              ...indexLoop(b, "shift index", zero, last, (to) => {
                const from = b.fresh();
                return [sum(to, one, from), ...moveElement(b, "shift", object, from, to)];
              }),
              ...deleteOrThrow(b, "shift", object, last),
              ...setLength(b, instr, "shift", object, read.key, last),
            ];
          },
          (empty) => [
            ...setLength(b, instr, "shift", object, read.key, length),
            b.intrinsic(instr, "js.value.undefined", [], empty),
          ],
          r,
        ),
      ];
    };
  return unlessAnsweredByRealm(b, "js.object.try-array-shift", [call.receiver], (r) =>
    arrayLikeReceiver(b, call, "shift", stringMutation(b, instr, "shift"), shift, r),
  )(result);
}

/**
 * Array.prototype.unshift (§23.1.3.37) moves the elements up by the number of arguments, from the last one down, and
 * Sets the arguments at the start. Without arguments it moves nothing.
 */
const unshiftOrdinary = insertArguments("unshift", (b, object, length, count) => {
  const [start, any] = [b.fresh(), b.fresh()];
  const elements = descending(b, length);
  const moved = (from: IrValueId): IrInstr[] => {
    const to = b.fresh();
    return [sum(from, count, to), ...moveElement(b, "unshift", object, from, to)];
  };
  const instrs: IrInstr[] = [
    numberConst(0, start),
    { kind: "binary", op: "f64.gt", lhs: count, rhs: start, result: any, resultType: BOOLEAN },
    statementIf(any, [
      ...elements.instrs,
      ...indexLoop(b, "unshift element", elements.first, elements.end, moved, DOWN),
    ]),
  ];
  return { start, instrs };
});

/** Array.prototype.unshift. */
export const arrayUnshift = insertOne("js.object.try-array-unshift-one", unshiftOrdinary);
