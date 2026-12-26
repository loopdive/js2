// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";

/** Visits every instruction of `fn`, those of nested buffers included, in program order. */
export function forEachInstr(fn: IrFunction, visit: (instr: IrInstr) => void): void {
  for (const { instrs } of fn.blocks) for (const root of instrs) forEachInstrDeep(root, visit);
}

/**
 * The type each SSA value of `fn` is defined with: parameters, async-plan
 * values, block arguments and instruction results, nested buffers included.
 */
export function irValueTypes(fn: IrFunction, definitions?: Map<IrValueId, IrInstr>): ReadonlyMap<IrValueId, IrType> {
  const types = new Map<IrValueId, IrType>();
  for (const param of fn.params) types.set(param.value, param.type);
  for (const value of fn.asyncPlan?.values ?? []) types.set(value.value, value.type);
  for (const { blockArgs, blockArgTypes } of fn.blocks)
    blockArgs.forEach((value, index) => types.set(value, blockArgTypes[index]!));
  indexResults(fn, types, definitions);
  return types;
}

export function valueDefinitions(fn: IrFunction) {
  const definitions = new Map<IrValueId, IrInstr>();
  indexResults(fn, undefined, definitions);
  return definitions;
}

/** Collect both indexes in one walk when a consumer needs both. */
function indexResults(fn: IrFunction, types?: Map<IrValueId, IrType>, definitions?: Map<IrValueId, IrInstr>) {
  forEachInstr(fn, (instr) => {
    const { result, resultType } = instr;
    if (result === null) return;
    definitions?.set(result, instr);
    if (resultType) types?.set(result, resultType);
  });
}

/** The `f64` that `value` is the box of, if it is one. */
export function numberInBox(
  value: IrValueId,
  types: ReadonlyMap<IrValueId, IrType>,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
): IrValueId | undefined {
  const box = definitions.get(value);
  if (box?.kind !== "box" || box.toType.kind !== "dynamic") return undefined;
  const type = types.get(box.value);
  return type?.kind === "val" && type.val.kind === "f64" ? box.value : undefined;
}
