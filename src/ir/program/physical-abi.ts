// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Native resources, frame plans and the final allocation all start with
// the same semantic bindings. Only an immutable program issued by preparation
// can share them. No allocation or supplemental row belongs to the saved map.
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { ProgramAbiMap, type ProgramAbiPlanEntry } from "./abi.js";
import type { PreparedIrProgram } from "./prepared-contracts.js";
import { isIssuedTypedIrProgram } from "./settled-verdict.js";

export type { ProgramAbiPlanEntry } from "./abi.js";
export type PhysicalAbi = ProgramAbiMap<PreparedIrProgram["inventory"]>;
const bases = new WeakMap<PreparedIrProgram, PhysicalAbi>();

// Issued source declarations are already sealed bottom up. Keep the
// ordinary records of the ABI map for entries copied to null prototypes.
// This base is sealed before use. Supplemental rows always use a fresh map.
class IssuedPlan extends ProgramAbiMap<PreparedIrProgram["inventory"]> {
  protected override snapshot(entry: ProgramAbiPlanEntry) {
    return Object.isFrozen(entry) && Object.getPrototypeOf(entry) === Object.prototype ? entry : super.snapshot(entry);
  }
}

/** A fresh planning and binding session. Callers must still seal any additions. */
export function physicalAbi(program: PreparedIrProgram): PhysicalAbi {
  const share = isIssuedTypedIrProgram(program) && !preparedValidationEnabled();
  let base = share ? bases.get(program) : undefined;
  if (!base) {
    base = share
      ? new IssuedPlan(program.inventory, program.derivedUnits)
      : new ProgramAbiMap(program.inventory, program.derivedUnits);
    for (const row of program.abi.entries) base.plan(row.plan);
    if (!share) return base;
    base.sealPlan();
    bases.set(program, base);
  }
  return new ProgramAbiMap(program.inventory, base);
}
