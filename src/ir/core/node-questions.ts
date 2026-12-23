// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What several passes ask about an instruction or a function. */
import type { IrFunction, IrInstr } from "./nodes.js";

/** The symbol of an intrinsic-bound call. */
export function calledIntrinsic(instr: IrInstr): string | undefined {
  return instr.kind === "call" && instr.target.binding.kind === "intrinsic" ? instr.target.binding.symbol : undefined;
}

/** A generator or an async function: it may stop and go on later, and its locals live in its frame. */
export function suspendsFunction(fn: IrFunction): boolean {
  return fn.asyncPlan !== undefined || fn.generatorBufferSlot !== undefined || (fn.funcKind ?? "regular") !== "regular";
}
