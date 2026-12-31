// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

export {
  createIrCountedStringAppendSiteId,
  parseIrCountedStringAppendSiteId,
  irCountedStringAppendSiteIdIsCurrent,
} from "../../shared/contracts/ir-counted-string-site-id.js";
import { forEachInstrDeep, type IrInstr } from "../nodes.js";

export type {
  IrCountedStringAppendSiteId,
  IrCountedStringAppendSiteIdentity,
} from "../../shared/contracts/ir-counted-string-identity.js";

/** Minimal function shape needed to select the final executable instruction roots. */
export interface IrCountedStringAppendFinalFunction {
  readonly blocks: readonly { readonly instrs: readonly IrInstr[] }[];
  readonly asyncPlan?: { readonly states: readonly { readonly body: readonly IrInstr[] }[] };
  readonly asyncRuntime?: { readonly states: readonly { readonly body: readonly IrInstr[] }[] };
}

/** Prefer prepared executable async states; the semantic plan is the pre-attachment fallback. */
export function collectFinalIrCountedStringAppendInstructions(
  fn: IrCountedStringAppendFinalFunction,
): readonly IrInstr[] {
  const asyncStates = fn.asyncRuntime?.states ?? fn.asyncPlan?.states ?? [];
  return [...fn.blocks.flatMap((block) => block.instrs), ...asyncStates.flatMap((state) => state.body)];
}

/** The site id names the function the append stands in, so no pass may copy one into another function. */
export function hasCountedStringAppend(fn: IrCountedStringAppendFinalFunction): boolean {
  let found = false;
  for (const instr of collectFinalIrCountedStringAppendInstructions(fn)) {
    forEachInstrDeep(instr, (nested) => {
      found ||= nested.kind === "string.repeat" && nested.countedStringAppendSite !== undefined;
    });
  }
  return found;
}
