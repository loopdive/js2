// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { forEachInstrDeep, type IrInstr } from "../core/nodes.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { PreparedIrProgramRuntimeProjection } from "./prepared-contracts.js";

/**
 * The first `js.number.box` demand `projection` cannot realize: only the native number-boundary policy of
 * wasmgc:standalone boxes a number (the physical body scan then requires its value setup for every occurrence).
 * The module keeps its name because the compiler-boundaries ratchet never drops an active layer's entry.
 */
export function numberBoxDemandGap(
  projection: PreparedIrProgramRuntimeProjection,
): { readonly unitId: IrUnitId; readonly detail: string } | undefined {
  if (
    projection.backend === "wasmgc" &&
    projection.target === "standalone" &&
    projection.prepared.manifest.policy.numberBoundary.box === "native"
  )
    return undefined;
  for (const fn of projection.prepared.functions) {
    let demanded = false;
    const visit = (instruction: IrInstr): void => {
      demanded ||= instruction.kind === "intrinsic" && instruction.id === "js.number.box";
    };
    const roots = [
      ...fn.blocks.flatMap((block) => block.instrs),
      ...(fn.asyncPlan?.states.flatMap((state) => state.body) ?? []),
    ];
    for (const root of roots) {
      forEachInstrDeep(root, visit);
      if (demanded) return { unitId: fn.unitId, detail: "number boxing requires the native number-boundary provider" };
    }
  }
  return undefined;
}
