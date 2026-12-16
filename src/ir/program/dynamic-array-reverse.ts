// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeReceiver, deleteOrThrow, indexKey, lengthOfArrayLike, setOrThrow } from "./dynamic-array-like.js";
import { indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";

const METHOD = "reverse";
/** The run-time abort on a String or String object: the realm lacks a String's own index properties. */
const STRING_INDICES = "Array.prototype.reverse on a String: the realm lacks its index properties";

/**
 * (#8056) Array.prototype.reverse (§23.1.3.26): each pair of indices from the ends inwards, below the middle, swaps
 * what it holds: present elements are exchanged, and an element whose partner is a hole moves into it.
 */
export function arrayReverse(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  /** HasProperty, then Get where present, of `object`'s `key` (steps 7.c–f). */
  const element = (object: IrValueId, key: IrValueId) => {
    const [exists, value] = [b.fresh(), b.fresh()];
    return {
      exists,
      value,
      instrs: [
        realmCall("js.object.has", [object, key], exists),
        b.branch(
          exists,
          (r) => [realmCall("js.object.get", [object, key, object], r)],
          (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
          value,
          CARRIER,
        ),
      ],
    };
  };
  const swap = (object: IrValueId, length: IrValueId) => (lower: IrValueId) => {
    const [one, last, upper, lowerKey, upperKey] = Array.from({ length: 5 }, b.fresh);
    const lowerElement = element(object, lowerKey);
    const upperElement = element(object, upperKey);
    const set = (key: IrValueId, value: IrValueId) => setOrThrow(b, METHOD, object, key, value);
    const remove = (key: IrValueId) => deleteOrThrow(b, METHOD, object, key);
    return [
      numberConst(1, one),
      { kind: "binary", op: "f64.sub", lhs: length, rhs: one, result: last, resultType: F64 },
      { kind: "binary", op: "f64.sub", lhs: last, rhs: lower, result: upper, resultType: F64 },
      ...indexKey(b, lower, lowerKey),
      ...indexKey(b, upper, upperKey),
      ...lowerElement.instrs,
      ...upperElement.instrs,
      statementIf(
        upperElement.exists,
        [
          ...set(lowerKey, upperElement.value),
          statementIf(lowerElement.exists, set(upperKey, lowerElement.value), remove(upperKey)),
        ],
        [statementIf(lowerElement.exists, [...remove(lowerKey), ...set(upperKey, lowerElement.value)])],
      ),
    ] satisfies IrInstr[];
  };
  const reverse = (object: IrValueId) => (r: IrValueId) => {
    const [length, two, half, middle, zero] = Array.from({ length: 5 }, b.fresh);
    return [
      ...lengthOfArrayLike(b, instr, object, length).instrs,
      numberConst(2, two),
      { kind: "binary", op: "f64.div", lhs: length, rhs: two, result: half, resultType: F64 },
      { kind: "unary", op: "f64.floor", rand: half, result: middle, resultType: F64 },
      numberConst(0, zero),
      ...indexLoop(b, `${METHOD} lower index`, zero, middle, swap(object, length)),
      carried(object, r),
    ] satisfies IrInstr[];
  };
  const onString = (r: IrValueId) => b.abort(instr, STRING_INDICES, r);
  return arrayLikeReceiver(b, call, METHOD, onString, reverse, result);
}
