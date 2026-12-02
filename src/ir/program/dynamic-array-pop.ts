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
} from "./dynamic-array-like.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, numberConst } from "./dynamic-value-types.js";

const METHOD = "pop";

/** Array.prototype.pop (§23.1.3.22) reads the last element, deletes it, then writes length, even for an empty receiver. */
export function arrayPop(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const pop =
    (object: IrValueId) =>
    (r: IrValueId): IrInstr[] => {
      const [length, zero, nonempty] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        ...lengthOfArrayLike(b, instr, object, length),
        numberConst(0, zero),
        { kind: "binary", op: "f64.gt", lhs: length, rhs: zero, result: nonempty, resultType: BOOLEAN },
        b.branch(
          nonempty,
          (element) => {
            const [one, index, key] = [b.fresh(), b.fresh(), b.fresh()];
            return [
              numberConst(1, one),
              { kind: "binary", op: "f64.sub", lhs: length, rhs: one, result: index, resultType: F64 },
              ...indexKey(b, index, key),
              realmCall("js.object.get", [object, key, object], element),
              ...deleteOrThrow(b, METHOD, object, key),
              ...setLength(b, instr, METHOD, object, index),
            ];
          },
          (empty) => [
            ...setLength(b, instr, METHOD, object, zero),
            b.intrinsic(instr, "js.value.undefined", [], empty),
          ],
          r,
          CARRIER,
        ),
      ];
    };
  return arrayLikeReceiver(b, call, METHOD, stringMutation(b, instr, METHOD), pop, result);
}
