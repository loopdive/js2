// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrType } from "../core/types.js";
import type { IrGlobalRef } from "../core/value-references.js";
import type { ProgramAbiOrderKey } from "../program/abi.js";
import type { IrProgramCallableBindingRecord } from "../program/callable-bindings.js";
import type { TypedIrProgramGlobal } from "../program/input-contracts.js";
import type { PreparedIrAbiEntry } from "../program/prepared-contracts.js";
import { preparedIrProgramCallableResults } from "../program-callable-contract.js";
import type { PreparedIrFunction } from "../runtime/contracts/prepared.js";

function sameOrder(a: ProgramAbiOrderKey, b: ProgramAbiOrderKey) {
  return a.sourceOrder === b.sourceOrder && a.declarationOrder === b.declarationOrder;
}

// Reuse a declaration from the private draft, or a frozen one from the last
// issued program. Compare the actual types, including facts absent from the
// physical signature. Inside a draft the caller checks the whole unit order.
export function sameFunctionEntry(
  { plan, contract }: PreparedIrAbiEntry,
  fn: PreparedIrFunction,
  order?: ProgramAbiOrderKey,
) {
  const { intent } = plan;
  if (
    intent.kind !== "callable" ||
    intent.origin !== "source" ||
    intent.unitId !== fn.unitId ||
    plan.displayName !== fn.name ||
    (order && !sameOrder(plan.order, order)) ||
    contract.kind !== "callable" ||
    fn.asyncPlan ||
    contract.promise ||
    contract.generator
  )
    return false;
  const results = preparedIrProgramCallableResults(fn);
  return (
    contract.params.length === fn.params.length &&
    contract.results.length === results.length &&
    fn.params.every((param, i) => param.type === contract.params[i]) &&
    results.every((type, i) => type === contract.results[i])
  );
}

export function sameGlobalEntry(
  { plan, contract }: PreparedIrAbiEntry,
  order: ProgramAbiOrderKey,
  identity: TypedIrProgramGlobal["identity"],
  ref: IrGlobalRef,
  type: IrType,
) {
  const { intent } = plan;
  return (
    intent.kind === "global" &&
    intent.origin === "source" &&
    intent.sourceId === identity.sourceId &&
    intent.unitId === identity.storageOwnerUnitId &&
    sameOrder(plan.order, order) &&
    contract.kind === "global" &&
    contract.ref === ref &&
    contract.type === type
  );
}

// The caller has already checked that this alias's target was itself reused.
export function sameAliasEntry(
  { plan }: PreparedIrAbiEntry,
  order: ProgramAbiOrderKey,
  alias: IrProgramCallableBindingRecord,
) {
  const { intent } = plan;
  return (
    intent.kind === "callable" &&
    intent.origin === "module-alias" &&
    plan.id === alias.bindingId &&
    plan.displayName === alias.localName &&
    plan.aliasOf === alias.canonicalBindingId &&
    intent.sourceId === alias.sourceId &&
    intent.aliasKind === alias.kind &&
    intent.targetUnitId === alias.targetUnitId &&
    sameOrder(plan.order, order)
  );
}
