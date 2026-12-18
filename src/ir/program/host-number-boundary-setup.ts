// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { forEachInstrDeep } from "../core/nodes.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { PreparedIrProgramRuntimeProjection } from "./prepared-contracts.js";

/**
 * The first `js.number.box` demand `projection` cannot realize. Only the native number-boundary policy of
 * wasmgc:standalone boxes a number, through its separately authenticated value recipe (the physical body scan still
 * requires that setup and its reserved callable for every box occurrence). The host provider this module once planned
 * left with the JS host mode (#8057); its path stays because the active-layer boundary ratchet keeps entry names.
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
  for (const fn of projection.prepared.functions)
    for (const buffer of [
      ...fn.blocks.map((block) => block.instrs),
      ...(fn.asyncPlan?.states.map((state) => state.body) ?? []),
    ]) {
      let demanded = false;
      for (const root of buffer)
        forEachInstrDeep(root, (instruction) => {
          demanded ||= instruction.kind === "intrinsic" && instruction.id === "js.number.box";
        });
      if (demanded) return { unitId: fn.unitId, detail: "number boxing requires the native number-boundary provider" };
    }
  return undefined;
}
