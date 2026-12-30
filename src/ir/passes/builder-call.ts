// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { rememberedByFunction } from "../analysis/function-answers.js";
import { useCountsOf } from "../analysis/function-uses.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import type { IrFunction, IrInstrCall, IrValueId } from "../nodes.js";

/** A builder can have length, final-unit and full-text consumers in one program.
 * The counts are read-only and belong to this exact function body. */
export const builderUses = rememberedByFunction(useCountsOf);

/** Changing the callee invalidates the original call's effects and allocation. */
export function builderCall(call: IrInstrCall, target: IrFunction, result: IrValueId): IrInstrCall {
  return {
    kind: "call",
    target: irUnitFuncRef(target),
    args: call.args,
    result,
    resultType: target.resultTypes[0]!,
    site: call.site,
  };
}
