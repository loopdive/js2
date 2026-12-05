// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mapNestedBuffers, type IrFuncRef, type IrFunction, type IrInstr } from "../core/nodes.js";

/**
 * Retarget every call of `fn` (nested buffers included) whose target `retarget` answers another for; `fn` itself when
 * it has none.
 */
export function retargetCalls(fn: IrFunction, retarget: (target: IrFuncRef) => IrFuncRef | undefined): IrFunction {
  let changed = false;
  const mapBuffer = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const mapped = buffer.map((instr) => {
      const nested = mapNestedBuffers(instr, mapBuffer);
      const target = nested.kind === "call" ? retarget(nested.target) : undefined;
      if (nested.kind !== "call" || target === undefined) return nested;
      changed = true;
      return { ...nested, target };
    });
    return mapped.every((instr, index) => instr === buffer[index]) ? buffer : mapped;
  };
  const blocks = fn.blocks.map((block) => ({ ...block, instrs: mapBuffer(block.instrs) }));
  return changed ? { ...fn, blocks } : fn;
}
