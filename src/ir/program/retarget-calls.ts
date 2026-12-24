// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mapNestedBuffers, type IrFuncRef, type IrFunction, type IrInstr } from "../core/nodes.js";

type IrCall = Extract<IrInstr, { kind: "call" }>;

/** Replace every call of `fn` (nested buffers included) for which `replace` answers another; `fn` itself without one. */
export function replaceCalls(fn: IrFunction, replace: (call: IrCall) => IrCall | undefined): IrFunction {
  let changed = false;
  const mapBuffer = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const mapped = buffer.map((instr) => {
      const nested = mapNestedBuffers(instr, mapBuffer);
      const replaced = nested.kind === "call" ? replace(nested) : undefined;
      if (replaced === undefined) return nested;
      changed = true;
      return replaced;
    });
    return mapped.every((instr, index) => instr === buffer[index]) ? buffer : mapped;
  };
  const blocks = fn.blocks.map((block) => ({ ...block, instrs: mapBuffer(block.instrs) }));
  return changed ? { ...fn, blocks } : fn;
}

/** Give every call of `fn` whose target `retarget` answers another for that target. */
export const retargetCalls = (fn: IrFunction, retarget: (target: IrFuncRef) => IrFuncRef | undefined): IrFunction =>
  replaceCalls(fn, (call) => {
    const target = retarget(call.target);
    return target && { ...call, target };
  });
