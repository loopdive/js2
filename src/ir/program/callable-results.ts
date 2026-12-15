// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrAsyncPlan } from "../core/async-plan.js";
import type { IrFunction, IrType } from "../core/nodes.js";
import { preparedIrDataMismatch } from "./data.js";
import type { PreparedIrAbiContract } from "./prepared-contracts.js";

type CallablePlanAbi = Pick<Extract<PreparedIrAbiContract, { kind: "callable" }>, "promise" | "generator">;

const objectResults: readonly IrType[] = Object.freeze([
  Object.freeze({ kind: "val" as const, val: Object.freeze({ kind: "externref" as const }) }),
]);

/** Complete-program callers receive a Promise or a generator object, independently of the body's completion. */
export function preparedIrProgramCallableResults(fn: Pick<IrFunction, "funcKind" | "resultTypes">): readonly IrType[] {
  return fn.funcKind === "async" || fn.funcKind === "generator" ? objectResults : fn.resultTypes;
}

/** The plan ABI a callable contract carries: an async owner's Promise ABI or a generator owner's generator ABI. */
export function callablePlanAbi(plan: IrAsyncPlan | undefined): CallablePlanAbi {
  if (!plan) return {};
  return plan.kind === "async-function" ? { promise: plan.abi } : { generator: plan.abi };
}

/** Whether `contract` carries another plan ABI than `plan`'s owner declares. */
export function callablePlanAbiMismatch(contract: CallablePlanAbi, plan: IrAsyncPlan | undefined): boolean {
  const declared = callablePlanAbi(plan);
  return (["promise", "generator"] as const).some(
    (kind) => preparedIrDataMismatch(contract[kind] ?? null, declared[kind] ?? null) !== undefined,
  );
}
