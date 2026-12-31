// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10147) A store into a parameter that the compiler proved to hold only numbers (`number-parameters.ts`). The proof
 * goes by the source: the element of a typed array makes a number of any sum. The lowering has that number as a dynamic
 * value where the array is an object of the realm.
 */
import { takesProven } from "../../shared/passed-as-proven.js";
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import { asVal, type IrType, type IrValueId } from "../nodes.js";

type Lowering = { readonly builder: IrFunctionBuilder; readonly checker?: ts.TypeChecker };

/**
 * `value` as a variable of `type` takes it. (#9591) A body for direct calls gives what may be a missing element as a
 * number or undefined. A variable that holds plain numbers has no use that can tell undefined from NaN: one that has
 * holds the dynamic value. Any other dynamic value becomes a number where the compiler proved so for `target`.
 */
export function asStoredNumber(
  value: IrValueId,
  type: IrType,
  { builder, checker }: Lowering,
  target?: ts.Identifier,
): IrValueId {
  if (asVal(type)?.kind !== "f64" || builder.typeOf(value).kind !== "dynamic") return value;
  const isProven = target && checker && takesProven(target, checkerOracleOf(checker));
  return isProven || builder.numberContent(value) !== undefined ? builder.emitDynToNumber(value) : value;
}
