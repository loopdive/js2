// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What several passes ask about an instruction or a function. */
import type { IrBranch, IrFunction, IrInstr, IrTerminator } from "./nodes.js";

/** The symbol of an intrinsic-bound call. */
export function calledIntrinsic(instr: IrInstr): string | undefined {
  return instr.kind === "call" && instr.target.binding.kind === "intrinsic" ? instr.target.binding.symbol : undefined;
}

/** A generator or an async function: it may stop and go on later, and its locals live in its frame. */
export function suspendsFunction(fn: IrFunction): boolean {
  return fn.asyncPlan !== undefined || fn.generatorBufferSlot !== undefined || (fn.funcKind ?? "regular") !== "regular";
}

interface SplitFunction extends IrFunction {
  readonly asyncRuntime?: { readonly states: readonly { readonly body: readonly IrInstr[] }[] };
}

/** The instructions of a function: of its blocks, and of the states a suspending one is split into. */
export function instructionBuffersOf({ blocks, asyncPlan, asyncRuntime }: SplitFunction): (readonly IrInstr[])[] {
  const states = [...(asyncPlan?.states ?? []), ...(asyncRuntime?.states ?? [])];
  return [...blocks.map((block) => block.instrs), ...states.map((state) => state.body)];
}

/** Where a block goes on. */
export function successorsOf(terminator: IrTerminator): readonly IrBranch[] {
  if (terminator.kind === "br") return [terminator.branch];
  return terminator.kind === "br_if" ? [terminator.ifTrue, terminator.ifFalse] : [];
}
