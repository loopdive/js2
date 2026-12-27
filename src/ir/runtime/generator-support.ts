// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { forEachInstrDeep, type IrValueId } from "../core/nodes.js";
import { asVal, type IrType } from "../core/types.js";
import type { PreparedIrFunction as IrFunction } from "./contracts/prepared.js";

function valueTypesOf(fn: IrFunction): ReadonlyMap<IrValueId, IrType> {
  const result = new Map<IrValueId, IrType>();
  for (const param of fn.params) result.set(param.value, param.type);
  for (const value of fn.asyncPlan?.values ?? []) result.set(value.value, value.type);
  for (const block of fn.blocks) {
    for (let index = 0; index < block.blockArgs.length; index++) {
      const type = block.blockArgTypes[index];
      if (type) result.set(block.blockArgs[index]!, type);
    }
    for (const root of block.instrs) {
      forEachInstrDeep(root, (instr) => {
        if (instr.result !== null && instr.resultType) result.set(instr.result, instr.resultType);
      });
    }
  }
  return result;
}

/** True when a `gen.setReturn` value needs `__box_number` before the call. */
export function irGeneratorSetReturnNeedsBoxing(valueType: IrType | undefined): boolean {
  const val = valueType === undefined ? undefined : asVal(valueType);
  return val?.kind === "f64" || val?.kind === "i32";
}

/**
 * (#3526 F1-S3) Visit every `gen.setReturn` in `fn` with the value type the
 * attachment pass and lowering will both see.
 *
 * This is the SHARED input enumeration behind the freeze-time demand scan and
 * the attachment pass: same `funcKind` gate, same `valueTypesOf` map, same
 * deep instruction walk, same {@link irGeneratorSetReturnNeedsBoxing}
 * predicate. The two classify one population by construction rather than by
 * agreeing separately — which is what makes a manifest row that was frozen
 * before attachment a sound authority for it.
 */
export function forEachIrGeneratorSetReturn(fn: IrFunction, visit: (valueType: IrType | undefined) => void): void {
  if (fn.funcKind !== "generator") return;
  const valueTypes = valueTypesOf(fn);
  for (const block of fn.blocks) {
    for (const root of block.instrs) {
      forEachInstrDeep(root, (instr) => {
        if (instr.kind === "gen.setReturn") visit(valueTypes.get(instr.value));
      });
    }
  }
}

/**
 * True when any function in `fns` stashes a NUMERIC generator return value, so
 * the frozen runtime manifest must carry a boxing provider for the seam.
 */
export function irGeneratorNumberBoxDemand(fns: readonly IrFunction[]): boolean {
  let demanded = false;
  for (const fn of fns) {
    forEachIrGeneratorSetReturn(fn, (valueType) => {
      demanded ||= irGeneratorSetReturnNeedsBoxing(valueType);
    });
    if (demanded) return true;
  }
  return demanded;
}
