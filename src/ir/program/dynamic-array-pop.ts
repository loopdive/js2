// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  arrayLikeReceiver,
  deleteOrThrow,
  indexKey,
  lengthOfArrayLike,
  setLength,
  stringMutation,
  wherePositive,
} from "./dynamic-array-like.js";
import { objectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";

const METHOD = "pop";

/**
 * Array.prototype.pop (§23.1.3.22) reads the last element, deletes it, then writes length, even for an empty receiver
 * (whose `length` it Sets to +0).
 */
export function arrayPop(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const pop =
    (object: IrValueId) =>
    (r: IrValueId): IrInstr[] => {
      const length = b.fresh();
      const read = lengthOfArrayLike(b, instr, object, length);
      return [
        ...read.instrs,
        ...wherePositive(
          b,
          length,
          (element) => {
            const [one, index, key] = [b.fresh(), b.fresh(), b.fresh()];
            return [
              numberConst(1, one),
              { kind: "binary", op: "f64.sub", lhs: length, rhs: one, result: index, resultType: F64 },
              ...indexKey(b, index, key),
              objectOperation(b, "get", [object, key, object], element),
              ...deleteOrThrow(b, METHOD, object, key),
              ...setLength(b, instr, METHOD, object, read.key, index),
            ];
          },
          (empty) => [
            ...setLength(b, instr, METHOD, object, read.key, length),
            b.intrinsic(instr, "js.value.undefined", [], empty),
          ],
          r,
        ),
      ];
    };
  const [tail, missed] = [b.fresh(), b.fresh()];
  return [
    realmCall("js.object.try-array-pop", [call.receiver], tail),
    { kind: "unary", op: "ref.is_null", rand: tail, result: missed, resultType: BOOLEAN },
    b.branch(
      missed,
      (r) => arrayLikeReceiver(b, call, METHOD, stringMutation(b, instr, METHOD), pop, r),
      (r) => [carried(tail, r)],
      result,
      CARRIER,
    ),
  ];
}
