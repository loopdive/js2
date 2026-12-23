// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";

/** A shared function (`src/ir/objects/shared-functions.ts`): its dynamic parameters, and its result unless dynamic. */
export interface SharedFunction {
  readonly name: string;
  readonly parameters: readonly string[];
  readonly result?: IrType;
}

/** The call of the shared function of the helper `symbol` on `args`, at the site of `instr`, into `result`. */
export function sharedFunctionCall(
  instr: IrInstr,
  symbol: string,
  args: readonly IrValueId[],
  result: IrValueId,
  resultType: IrType,
): IrInstr {
  const site = instr.site === undefined ? {} : { site: instr.site };
  return { kind: "call", target: irRuntimeFuncRef(symbol), args, result, resultType, ...site };
}
