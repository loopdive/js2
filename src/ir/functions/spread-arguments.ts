// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8316) An argument list with a spread on the Prepared path, as the argument list a closure is applied to. */
import type { ts } from "../../ts-api.js";
import { accumulateArray } from "../arrays/array-accumulation.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { IR_CLOSURE_ARGUMENT_LIST } from "../core/closure-invocation-callables.js";
import { irVal, type IrValueId } from "../nodes.js";

export function spreadArgumentList(
  builder: IrFunctionBuilder,
  args: readonly ts.Expression[],
  lower: (expression: ts.Expression) => IrValueId,
): IrValueId {
  const { array, length } = accumulateArray(builder, args, lower);
  return builder.emitCall(
    irIntrinsicFuncRef(IR_CLOSURE_ARGUMENT_LIST),
    [builder.emitCoerceToExternref(array), length],
    irVal({ kind: "externref" }),
  )!;
}
