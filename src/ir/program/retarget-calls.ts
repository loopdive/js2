// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFuncRef, IrFunction, IrInstr } from "../core/nodes.js";
import { rewriteBlocks } from "../passes/rewriting.js";

type IrCall = Extract<IrInstr, { kind: "call" }>;

/** Replace every call of `fn` (nested buffers included) for which `replace` answers another; `fn` itself without one. */
export function replaceCalls(fn: IrFunction, replace: (call: IrCall) => IrCall | undefined): IrFunction {
  const blocks = rewriteBlocks(fn, (instr, out) => {
    out.push((instr.kind === "call" && replace(instr)) || instr);
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks };
}

/** Give every call of `fn` whose target `retarget` answers another for that target. */
export const retargetCalls = (fn: IrFunction, retarget: (target: IrFuncRef) => IrFuncRef | undefined): IrFunction =>
  replaceCalls(fn, (call) => {
    const target = retarget(call.target);
    return target && { ...call, target };
  });
