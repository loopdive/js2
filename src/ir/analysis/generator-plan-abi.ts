// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The generator-object ABI of a sync generator plan (#7850): its shape, which
 * suspend causes each plan kind may use, how `resolve` (the return completion)
 * must match it, and which semantic runtime intents it requires. The plan
 * graph itself is verified in `async-plan.ts`; the Promise ABI lives in
 * `promise-plan-abi.ts`.
 */

import { irTypeEquals, irVal, type IrType } from "../core/types.js";
import type { IrAsyncPlan, IrAsyncRuntimeIntent, IrGeneratorAbi, IrGeneratorPlan } from "../core/async-plan.js";
import {
  irAsyncPlanNeedsNumberBridge,
  verifyResolveOperand,
  verifyRuntimeIntentSet,
  type PlanAbiChecks,
  type PlanAbiReport,
} from "./promise-plan-abi.js";

// Generators reuse `promise.number.bridge` for f64 → externref boxing; renaming the intent is deferred.
const GENERATOR_RUNTIME_INTENTS: ReadonlySet<string> = new Set<IrAsyncRuntimeIntent>([
  "value.undefined",
  "promise.number.bridge",
]);

export function generatorAbi(returnType: IrType | null): IrGeneratorAbi {
  return Object.freeze({ kind: "generator-object", version: 1, returnType });
}

/**
 * The runtime intents of a generator plan: `undefined` completes every generator, and an f64 yielded
 * (`numberOperand`) or returned value is boxed through the number bridge.
 */
export function generatorRuntimeIntents(completionType: IrType | null, numberOperand: boolean): IrAsyncRuntimeIntent[] {
  const returnsNumber = completionType !== null && irTypeEquals(completionType, irVal({ kind: "f64" }));
  return ["value.undefined", ...(numberOperand || returnsNumber ? ["promise.number.bridge" as const] : [])];
}

/**
 * An async plan suspends only at awaits. A generator plan suspends only at
 * yields and at exactly one start suspend, which ends its entry state.
 */
export function verifySuspendCauses(plan: IrAsyncPlan, report: PlanAbiReport): void {
  let starts = 0;
  for (const state of plan.states) {
    const terminator = state.terminator;
    if (terminator.kind !== "suspend") continue;
    if (plan.kind === "async-function" && terminator.cause !== undefined) {
      report("invalid-suspend", `state ${state.id} has a ${terminator.cause} suspend in an async plan`, state.id);
    }
    if (plan.kind === "generator" && terminator.cause === undefined) {
      report("invalid-suspend", `state ${state.id} awaits in a generator plan`, state.id);
    }
    if (terminator.cause !== "start") continue;
    starts++;
    if (state.id !== plan.entry) {
      report("invalid-suspend", `state ${state.id} has a start suspend outside the entry state`, state.id);
    }
  }
  if (plan.kind === "generator" && starts !== 1) {
    report("invalid-suspend", `a generator plan needs exactly one start suspend, found ${starts}`);
  }
}

/**
 * The generator ABI's checks: its literal shape; a `resolve` is the return completion, so its operand matches
 * `abi.returnType`; the declared intents are generator vocabulary, unique, and cover what the plan needs.
 */
export function generatorPlanAbiChecks(plan: IrGeneratorPlan, report: PlanAbiReport): PlanAbiChecks {
  return {
    abi: () => {
      if (plan.abi.kind !== "generator-object" || plan.abi.version !== 1) {
        report("invalid-abi", "generators must expose generator-object ABI v1");
      }
    },
    resolve: (state, values) => verifyResolveOperand(plan.abi.returnType, "generator", state, values, report),
    runtimeIntents: () =>
      verifyRuntimeIntentSet(
        plan,
        { name: "generator", admits: (intent) => GENERATOR_RUNTIME_INTENTS.has(intent) },
        new Set(generatorRuntimeIntents(plan.abi.returnType, irAsyncPlanNeedsNumberBridge(plan))),
        report,
      ),
  };
}
