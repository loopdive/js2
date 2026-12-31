// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { forEachInstrDeep, type IrInstr, type IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { PreparedIrFunction } from "./contracts/prepared.js";

/**
 * (#1850, #1924) Index the definitions, types and optional cross-block owners in one walk.
 * A nested instruction belongs to its enclosing top-level block. Parameters are visible everywhere.
 * For malformed duplicate definitions the loop and return checks see the first typed definition,
 * falling back to arguments of the current block. Other rules see the last type, including block args.
 */
export function verificationValues(func: PreparedIrFunction, crossBlock: boolean) {
  const defBlock = crossBlock ? new Map<IrValueId, number>() : null;
  const typeOf = new Map<IrValueId, IrType>();
  const operandTypes = new Map<IrValueId, IrType>();
  const definitions = new Map<IrValueId, IrInstr>();
  function define(value: IrValueId, type: IrType) {
    typeOf.set(value, type);
    if (!operandTypes.has(value)) operandTypes.set(value, type);
  }
  for (const p of func.params) define(p.value, p.type);
  for (const block of func.blocks) {
    for (let i = 0; i < block.blockArgs.length; i++) {
      const arg = block.blockArgs[i]!;
      defBlock?.set(arg, block.id);
      const type = block.blockArgTypes[i];
      if (type) typeOf.set(arg, type);
    }
    const record = (instr: IrInstr) => {
      if (instr.result === null) return;
      definitions.set(instr.result, instr);
      defBlock?.set(instr.result, block.id);
      if (instr.resultType) define(instr.result, instr.resultType);
    };
    for (const root of block.instrs) forEachInstrDeep(root, record);
  }
  // Async projections contribute definitions to operation checks, never local SSA types or blocks.
  const projected = (instr: IrInstr) => {
    if (instr.result !== null) definitions.set(instr.result, instr);
  };
  for (const state of func.asyncPlan?.states ?? []) for (const root of state.body) forEachInstrDeep(root, projected);
  for (const state of func.asyncRuntime?.states ?? []) for (const root of state.body) forEachInstrDeep(root, projected);
  return { typeOf, operandTypes, definitions, defBlock };
}
