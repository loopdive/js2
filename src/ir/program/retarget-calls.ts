// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFuncRef, IrFunction, IrInstr } from "../core/nodes.js";
import { replaceInstruction } from "../packed/edits.js";
import { onPacked } from "../packed/reading.js";

type IrCall = Extract<IrInstr, { kind: "call" }>;

/**
 * Replace every call of `fn` (nested buffers included) for which `replace` answers another instruction; `fn` itself without one.
 * The blocks of `fn` are in order, as the builder makes them.
 */
export const replaceCalls = (fn: IrFunction, replace: (call: IrCall) => IrInstr | undefined): IrFunction =>
  onPacked(fn, (packed) => {
    let changed = false;
    packed.forEachInstruction((instr) => {
      const call = packed.sources[instr]!;
      const replaced = call.kind === "call" ? replace(call) : undefined;
      if (replaced === undefined) return;
      replaceInstruction(packed, instr, replaced);
      changed = true;
    });
    return changed;
  });

/** Give every call of `fn` whose target `retarget` answers another for that target. */
export const retargetCalls = (fn: IrFunction, retarget: (target: IrFuncRef) => IrFuncRef | undefined): IrFunction =>
  replaceCalls(fn, (call) => {
    const target = retarget(call.target);
    return target && { ...call, target };
  });
