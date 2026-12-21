// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mapNestedBuffers, type IrFuncRef, type IrFunction, type IrInstr } from "../core/nodes.js";

export type IrCall = Extract<IrInstr, { kind: "call" }>;

/** Rewrite every call of `fn` (nested buffers included) `rewrite` answers another for; `fn` itself when it has none. */
export function rewriteCalls(fn: IrFunction, rewrite: (call: IrCall) => IrCall | undefined): IrFunction {
  let changed = false;
  const mapBuffer = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const mapped = buffer.map((instr) => {
      const nested = mapNestedBuffers(instr, mapBuffer);
      const rewritten = nested.kind === "call" ? rewrite(nested) : undefined;
      if (rewritten === undefined) return nested;
      changed = true;
      return rewritten;
    });
    return mapped.every((instr, index) => instr === buffer[index]) ? buffer : mapped;
  };
  const blocks = fn.blocks.map((block) => ({ ...block, instrs: mapBuffer(block.instrs) }));
  return changed ? { ...fn, blocks } : fn;
}

/** Retarget every call of `fn` whose target `retarget` answers another for; `fn` itself when it has none. */
export function retargetCalls(fn: IrFunction, retarget: (target: IrFuncRef) => IrFuncRef | undefined): IrFunction {
  return rewriteCalls(fn, (call) => {
    const target = retarget(call.target);
    return target === undefined ? undefined : { ...call, target };
  });
}
