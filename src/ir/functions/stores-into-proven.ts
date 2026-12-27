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

/** `value` as `target`, a variable of `type`, takes it. */
export function asProvenNumber(
  target: ts.Identifier,
  value: IrValueId,
  type: IrType,
  { builder, checker }: { readonly builder: IrFunctionBuilder; readonly checker?: ts.TypeChecker },
): IrValueId {
  const converts =
    asVal(type)?.kind === "f64" &&
    builder.typeOf(value).kind === "dynamic" &&
    checker !== undefined &&
    takesProven(target, checkerOracleOf(checker));
  return converts ? builder.emitDynToNumber(value) : value;
}
