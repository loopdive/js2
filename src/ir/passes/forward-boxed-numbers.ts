// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { verifyIrIntrinsicSignature } from "../analysis/intrinsics.js";
import { irValueTypes } from "../analysis/value-types.js";
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../nodes.js";
import { renameInstrOperands, renameTerminatorOperands } from "./inline-small.js";

/**
 * The native number carrier stores either an exact signed i31 or the original
 * f64 (including -0). Its inverse can use the same SSA snapshot even across
 * effects. Never chase a mutable home or substitute a new read of its value.
 * Hygiene drops a box only when the last carrier consumer is gone.
 */
export function forwardBoxedNumbers(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const boxes = new Map<IrValueId, IrValueId>();
  const rename = new Map<IrValueId, IrValueId>();
  let types: ReturnType<typeof irValueTypes> | undefined;
  const visit = (instr: IrInstr): void => {
    if (instr.result === null) return;
    // A narrowed use may copy a carrier into a fresh externref. A known
    // number box already is an externref, so this copy preserves its payload.
    if (instr.kind === "coerce.to_externref") {
      const raw = boxes.get(instr.value);
      const type = instr.resultType;
      if (raw !== undefined && type?.kind === "val" && type.val.kind === "externref" && !type.typeRef)
        boxes.set(instr.result, raw);
      return;
    }
    if (
      instr.kind !== "intrinsic" ||
      (instr.id !== "js.number.box" && instr.id !== "js.number.unbox") ||
      instr.provider ||
      verifyIrIntrinsicSignature(instr, (types ??= irValueTypes(fn))).length > 0
    )
      return;
    const input = instr.args[0]!;
    if (instr.id === "js.number.box") boxes.set(instr.result, rename.get(input) ?? input);
    else {
      const raw = boxes.get(input);
      if (raw !== undefined) rename.set(instr.result, raw);
    }
  };
  for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, visit);
  if (!rename.size) return fn;
  return {
    ...fn,
    blocks: fn.blocks.map((block) => ({
      ...block,
      instrs: block.instrs.map((instr) => renameInstrOperands(instr, rename)),
      terminator: renameTerminatorOperands(block.terminator, rename),
    })),
  };
}
