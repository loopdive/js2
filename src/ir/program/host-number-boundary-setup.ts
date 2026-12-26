// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { functionContents } from "../analysis/function-contents.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { PreparedIrProgramRuntimeProjection } from "./prepared-contracts.js";

/**
 * The first `js.number.box` demand `projection` cannot realize: only the native number-boundary policy of
 * standalone boxes a number (the physical body scan then requires its value setup for every occurrence).
 * The module keeps its name because the compiler-boundaries ratchet never drops an active layer's entry.
 */
export function numberBoxDemandGap(
  projection: PreparedIrProgramRuntimeProjection,
): { readonly unitId: IrUnitId; readonly detail: string } | undefined {
  if (projection.target === "standalone" && projection.prepared.manifest.policy.numberBoundary.box === "native")
    return undefined;
  for (const fn of projection.prepared.functions) {
    if (
      functionContents(fn)
        .ofKind("intrinsic")
        .some(({ id }) => id === "js.number.box")
    )
      return { unitId: fn.unitId, detail: "number boxing requires the native number-boundary provider" };
  }
  return undefined;
}
