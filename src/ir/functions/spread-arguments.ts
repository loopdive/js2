// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8316, #8337) ArgumentListEvaluation (§13.3.8.1) of an argument list with a spread on the Prepared path: the
 * arguments from left to right, each spread's iterator exhausted before the next argument, into an Array only the call
 * site holds.
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { IR_CLOSURE_ARGUMENT_LIST } from "../core/closure-invocation-callables.js";
import { iterateDynamic } from "../dynamic/dynamic-iteration.js";
import { iterationArray } from "../dynamic/iteration-array.js";
import { irVal, type IrValueId } from "../nodes.js";

/** The dynamic value of an argument, or of the expression a spread argument iterates. */
type LowerArgument = (expression: ts.Expression) => IrValueId;

export const hasSpread = (args: readonly ts.Expression[]): boolean => args.some(ts.isSpreadElement);

/** The arguments as an Array and, read after it, their count. */
export function spreadArguments(builder: IrFunctionBuilder, args: readonly ts.Expression[], lower: LowerArgument) {
  const { array, append, consume, length } = iterationArray(builder);
  for (const arg of args) {
    if (ts.isSpreadElement(arg)) iterateDynamic(builder, lower(arg.expression), consume);
    else append(lower(arg));
  }
  return { array, length };
}

/** The arguments as the argument list a closure is applied to. */
export function spreadArgumentList(
  builder: IrFunctionBuilder,
  args: readonly ts.Expression[],
  lower: LowerArgument,
): IrValueId {
  const { array, length } = spreadArguments(builder, args, lower);
  return builder.emitCall(
    irIntrinsicFuncRef(IR_CLOSURE_ARGUMENT_LIST),
    [builder.emitCoerceToExternref(array), length()],
    irVal({ kind: "externref" }),
  )!;
}
