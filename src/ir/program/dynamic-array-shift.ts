// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8512) Array.prototype.shift and unshift: the methods that move every element of an array-like by a distance. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  arrayLikeReceiver,
  deleteOrThrow,
  getIndex,
  indexKey,
  lengthOfArrayLike,
  presentElement,
  setLength,
  setOrThrow,
  stringMutation,
  unlessRemovedByRealm,
  wherePositive,
} from "./dynamic-array-like.js";
import { insertArguments } from "./dynamic-array-push.js";
import { DOWN, descending, indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BOOLEAN, F64, numberConst, statementIf } from "./dynamic-value-types.js";

/** Moves the element of `object` at the index `from` to `to`; a hole moves as the deletion of what `to` held. */
export function moveElement(
  b: ObjectStaticBuilders,
  method: string,
  object: IrValueId,
  from: IrValueId,
  to: IrValueId,
): IrInstr[] {
  const [fromKey, toKey] = [b.fresh(), b.fresh()];
  return [
    ...indexKey(b, from, fromKey),
    ...indexKey(b, to, toKey),
    ...presentElement(
      b,
      object,
      fromKey,
      (value) => setOrThrow(b, method, object, toKey, value),
      deleteOrThrow(b, method, object, toKey),
    ),
  ];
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
            const [zero, one, last, lastKey] = Array.from({ length: 4 }, b.fresh);
            return [
              numberConst(0, zero),
              ...getIndex(b, object, zero, first),
              numberConst(1, one),
              { kind: "binary", op: "f64.sub", lhs: length, rhs: one, result: last, resultType: F64 },
              ...indexLoop(b, "shift index", zero, last, (to) => {
                const from = b.fresh();
                return [
                  { kind: "binary", op: "f64.add", lhs: to, rhs: one, result: from, resultType: F64 },
                  ...moveElement(b, "shift", object, from, to),
                ];
              }),
              ...indexKey(b, last, lastKey),
              ...deleteOrThrow(b, "shift", object, lastKey),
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
  return unlessRemovedByRealm(
    b,
    call,
    "js.object.try-array-shift",
    (r) => arrayLikeReceiver(b, call, "shift", stringMutation(b, instr, "shift"), shift, r),
    result,
  );
}

/**
 * Array.prototype.unshift (§23.1.3.37) moves the elements up by the number of arguments, from the last one down, and
 * Sets the arguments at the start. Without arguments it moves nothing.
 */
export const arrayUnshift = insertArguments("unshift", (b, object, length, count) => {
  const [start, any] = [b.fresh(), b.fresh()];
  const elements = descending(b, length);
  const moved = (from: IrValueId): IrInstr[] => {
    const to = b.fresh();
    return [
      { kind: "binary", op: "f64.add", lhs: from, rhs: count, result: to, resultType: F64 },
      ...moveElement(b, "unshift", object, from, to),
    ];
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
