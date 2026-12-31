// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Most function signatures and globals have only types borrowed
// from the frozen ABI. Keep the planner's own lists and records when this
// holds, preserving the null prototype of the normal prepared-data copy.

import { isDeeplyFrozenPreparedIrValue } from "../program/data.js";
import type { PhysicalDefinedGlobal, PhysicalFunctionSlot } from "./program-physical-plan.js";

function seal(record: PhysicalFunctionSlot | PhysicalDefinedGlobal) {
  Object.setPrototypeOf(record, null);
  Object.freeze(record);
}

/** Only for the planner's newly built slots. Let the copier take any
 * converted carrier or mutable type rather than freezing through to it. */
export function sealPhysicalSlots(functions: PhysicalFunctionSlot[], globals: PhysicalDefinedGlobal[]) {
  for (const fn of functions) {
    if (
      fn.dynamicCarrier ||
      typeof fn.name !== "string" ||
      !fn.params.every(isDeeplyFrozenPreparedIrValue) ||
      !fn.results.every(isDeeplyFrozenPreparedIrValue)
    )
      continue;
    Object.freeze(fn.params);
    Object.freeze(fn.results);
    seal(fn);
  }
  for (const global of globals) {
    if (
      typeof global.name === "string" &&
      typeof global.mutable === "boolean" &&
      typeof global.bindingId === "string" &&
      isDeeplyFrozenPreparedIrValue(global.type)
    )
      seal(global);
  }
}
