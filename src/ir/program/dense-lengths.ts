// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The length that a dense array holds as a number: one test of the object instead of the search for a property. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import { booleanOf, F64, i32Const } from "./dynamic-value-types.js";

/** The length of a dense array into the i32 `length`, -1 for any other value, and that as a Number. */
function denseLengthRead(value: IrValueId, length: IrValueId) {
  const asNumber: Arm = (result) => [{ kind: "unary", op: "f64.convert_i32_s", rand: length, result, resultType: F64 }];
  return { read: realmCall("js.object.dense-length", [value], length), asNumber };
}

/** (#10025) `then` of the length of the array `object` as a Number, which is -1 where it is not a dense one. */
export function withDenseLength(
  b: Pick<ChainBuilders, "fresh">,
  object: IrValueId,
  then: (length: IrValueId) => IrInstr[],
): IrInstr[] {
  const length = b.fresh();
  const { read, asNumber } = denseLengthRead(object, b.fresh());
  return [read, ...asNumber(length), ...then(length)];
}

/** (#9968) `then` of the length of the dense array `value` as a Number, `other` for any other value; of `type`. */
export const whereDenseLength =
  (
    b: Pick<ChainBuilders, "fresh" | "branch">,
    value: IrValueId,
    then: (length: Arm) => Arm,
    other: Arm,
    type: IrType,
  ): Arm =>
  (result) => {
    const [dense, zero, isDense] = [b.fresh(), b.fresh(), b.fresh()];
    const { read, asNumber } = denseLengthRead(value, dense);
    return [
      read,
      i32Const(0, zero),
      booleanOf("i32.ge_s", dense, zero, isDense),
      b.branch(isDense, then(asNumber), other, result, type),
    ];
  };
