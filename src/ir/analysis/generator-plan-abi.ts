// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The generator-object ABI of a sync generator plan (#7850): its shape, which
 * suspend causes each plan kind may use, how `resolve` (the return completion)
 * must match it, and which semantic runtime intents it requires. The plan
 * graph itself is verified in `async-plan.ts`; the Promise ABI lives in
 * `promise-plan-abi.ts`.
 */

import type { IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import {
  suspendOperand,
  type IrAsyncPlan,
  type IrAsyncRuntimeIntent,
  type IrAsyncState,
  type IrGeneratorAbi,
  type IrGeneratorPlan,
} from "../core/async-plan.js";
import { verifyResolveOperand, verifyRuntimeIntentSet, type PlanAbiReport } from "./promise-plan-abi.js";

const GENERATOR_RUNTIME_INTENTS: ReadonlySet<string> = new Set<IrAsyncRuntimeIntent>([
  "value.undefined",
  "promise.number.bridge",
]);

export function generatorAbi(returnType: IrType | null): IrGeneratorAbi {
  return Object.freeze({ kind: "generator-object", version: 1, returnType });
}

export function verifyGeneratorAbi(plan: IrGeneratorPlan, report: PlanAbiReport): void {
  if (plan.abi.kind !== "generator-object" || plan.abi.version !== 1) {
    report("invalid-abi", "generators must expose generator-object ABI v1");
  }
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

/** A `resolve` terminator is the return completion, so its operand must match the ABI's return type. */
export function verifyGeneratorReturn(
  plan: IrGeneratorPlan,
  state: IrAsyncState,
  values: ReadonlyMap<IrValueId, IrType>,
  report: PlanAbiReport,
): void {
  verifyResolveOperand(plan.abi.returnType, "generator", state, values, report);
}

/** `undefined` completes every generator; an f64 yielded or returned value is boxed through the number bridge. */
function requiredRuntimeIntents(plan: IrGeneratorPlan): ReadonlySet<IrAsyncRuntimeIntent> {
  const required = new Set<IrAsyncRuntimeIntent>(["value.undefined"]);
  const types = new Map(plan.values.map(({ value, type }) => [value, type] as const));
  for (const { terminator } of plan.states) {
    const crossing =
      terminator.kind === "suspend"
        ? suspendOperand(terminator)
        : terminator.kind === "resolve"
          ? terminator.value
          : undefined;
    const type = crossing === undefined ? undefined : types.get(crossing);
    if (type?.kind === "val" && type.val.kind === "f64") required.add("promise.number.bridge");
  }
  return required;
}

/** The declared runtime intents are generator vocabulary, unique, and cover what the plan needs. */
export function verifyGeneratorRuntimeIntents(plan: IrGeneratorPlan, report: PlanAbiReport): void {
  verifyRuntimeIntentSet(
    plan,
    { name: "generator", admits: (intent) => GENERATOR_RUNTIME_INTENTS.has(intent) },
    requiredRuntimeIntents(plan),
    report,
  );
}
