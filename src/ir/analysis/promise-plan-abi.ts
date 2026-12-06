// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The canonical Promise ABI of an async plan: its shape, how `resolve`
 * terminators must match it, and which semantic runtime intents it requires.
 * The plan graph itself is verified in `async-plan.ts`; this module holds
 * what is specific to an async function's Promise, plus the resolve and
 * runtime-intent checks the generator ABI (`generator-plan-abi.ts`) shares.
 */

import { ASYNC_RUNTIME_FEATURES, isAsyncRuntimeFeature } from "../core/async-intents.js";
import type { IrValueId } from "../core/nodes.js";
import { irTypeEquals, type IrType } from "../core/types.js";
import {
  suspendOperand,
  type IrAsyncFunctionPlan,
  type IrAsyncPlan,
  type IrAsyncPlanInvariantCode,
  type IrAsyncRuntimeIntent,
  type IrAsyncState,
  type IrAsyncStateId,
  type IrAsyncTerminator,
  type IrCanonicalPromiseAbi,
} from "../core/async-plan.js";

export type PlanAbiReport = (
  code: Extract<
    IrAsyncPlanInvariantCode,
    | "invalid-abi"
    | "invalid-suspend"
    | "value-type-mismatch"
    | "unknown-runtime-intent"
    | "duplicate-runtime-intent"
    | "missing-runtime-intent"
  >,
  message: string,
  state?: IrAsyncStateId,
) => void;

/** The checks one plan kind's ABI adds to the kind-neutral graph verifier, bound to the plan once. */
export interface PlanAbiChecks {
  readonly abi: () => void;
  readonly resolve: (state: IrAsyncState, values: ReadonlyMap<IrValueId, IrType>) => void;
  readonly runtimeIntents: () => void;
}

const runtimeIntentOrder: readonly IrAsyncRuntimeIntent[] = ASYNC_RUNTIME_FEATURES;
const runtimeIntentRank = new Map(runtimeIntentOrder.map((intent, index) => [intent, index] as const));

export function canonicalPromiseAbi(fulfillmentType: IrType | null): IrCanonicalPromiseAbi {
  return Object.freeze({
    kind: "canonical-promise",
    version: 1,
    fulfillmentType,
    rejectionType: "dynamic",
    consumerContract: "promise-only",
    settlementTiming: "always-async",
  });
}

function verifyCanonicalPromiseAbi(plan: IrAsyncFunctionPlan, report: PlanAbiReport): void {
  const abi = plan.abi;
  if (
    abi.kind !== "canonical-promise" ||
    abi.version !== 1 ||
    abi.rejectionType !== "dynamic" ||
    abi.consumerContract !== "promise-only" ||
    abi.settlementTiming !== "always-async"
  ) {
    report("invalid-abi", "async functions must expose canonical Promise ABI v1 with always-async settlement");
  }
}

/** A `resolve` operand is absent exactly when the ABI completes with `undefined`, and otherwise has its type. */
export function verifyResolveOperand(
  completionType: IrType | null,
  abiName: string,
  state: IrAsyncState,
  values: ReadonlyMap<IrValueId, IrType>,
  report: PlanAbiReport,
): void {
  const terminator = state.terminator;
  if (terminator.kind !== "resolve") return;
  if (terminator.value === undefined ? completionType !== null : completionType === null) {
    report("value-type-mismatch", `state ${state.id} resolve arity does not match its ${abiName} ABI`, state.id);
  } else if (terminator.value !== undefined && completionType !== null) {
    const valueType = values.get(terminator.value);
    if (valueType && !irTypeEquals(valueType, completionType)) {
      report("value-type-mismatch", `state ${state.id} resolve type does not match its ${abiName} ABI`, state.id);
    }
  }
}

/** The part of a plan that decides its number crossings; a producer asks before the plan is sealed. */
export type PlanCrossings = Pick<IrAsyncPlan, "values" | "states">;

/** Whether the value table types a value as f64. */
function numberValues(plan: PlanCrossings): (value: IrValueId | undefined) => boolean {
  const numbers = new Set(
    plan.values.filter(({ type }) => type.kind === "val" && type.val.kind === "f64").map(({ value }) => value),
  );
  return (value) => value !== undefined && numbers.has(value);
}

/** Whether a terminator is an await that hands an f64 to the Promise runtime. */
function awaitsNumber(plan: PlanCrossings): (terminator: IrAsyncTerminator) => boolean {
  const isNumber = numberValues(plan);
  return (terminator) =>
    terminator.kind === "suspend" && terminator.cause === undefined && isNumber(terminator.awaited);
}

/** Some await of the plan hands an f64 to the Promise runtime. */
export function irAsyncPlanAwaitsNumber(plan: PlanCrossings): boolean {
  const awaitedNumber = awaitsNumber(plan);
  return plan.states.some(({ terminator }) => awaitedNumber(terminator));
}

/** Typed primitive crossings need number boxing/unboxing at the runtime boundary. */
export function irAsyncPlanNeedsNumberBridge(plan: PlanCrossings): boolean {
  const isNumber = numberValues(plan);
  return plan.states.some(
    (state) =>
      (state.resume?.type.kind === "val" && state.resume.type.val.kind === "f64") ||
      (state.terminator.kind === "suspend" && isNumber(suspendOperand(state.terminator))) ||
      (state.terminator.kind === "resolve" && isNumber(state.terminator.value)),
  );
}

function requiredRuntimeIntents(plan: IrAsyncFunctionPlan): ReadonlySet<IrAsyncRuntimeIntent> {
  const required = new Set<IrAsyncRuntimeIntent>(["promise.capability.create"]);
  if (plan.abi.fulfillmentType === null) required.add("value.undefined");
  const awaitedNumber = awaitsNumber(plan);
  for (const state of plan.states) {
    const terminator = state.terminator;
    switch (terminator.kind) {
      case "suspend":
        if (awaitedNumber(terminator)) required.add("promise.number.bridge");
        required.add("promise.resolve");
        required.add("promise.react");
        required.add("scheduler.enqueue");
        required.add("scheduler.drain");
        if (terminator.rejected.kind === "reject") required.add("promise.settle.reject");
        break;
      case "resolve":
        required.add("promise.settle.fulfill");
        break;
      case "reject":
        required.add("promise.settle.reject");
        break;
      case "goto":
      case "branch":
      case "complete":
        break;
    }
  }
  return required;
}

/** The declared runtime intents are in `vocabulary`, unique, and cover `required`. */
export function verifyRuntimeIntentSet(
  plan: IrAsyncPlan,
  vocabulary: { readonly name: string; readonly admits: (intent: string) => boolean },
  required: ReadonlySet<IrAsyncRuntimeIntent>,
  report: PlanAbiReport,
): void {
  const intents = new Set<IrAsyncRuntimeIntent>();
  for (const intent of plan.runtimeIntents) {
    if (!vocabulary.admits(intent)) {
      report("unknown-runtime-intent", `runtime intent ${String(intent)} is not ${vocabulary.name} vocabulary`);
      continue;
    }
    if (intents.has(intent)) report("duplicate-runtime-intent", `runtime intent ${intent} is duplicated`);
    intents.add(intent);
  }
  for (const intent of required) {
    if (!intents.has(intent)) report("missing-runtime-intent", `runtime intent ${intent} is required`);
  }
}

/**
 * The Promise ABI's checks: its literal shape; a `resolve` settles the Promise, so its operand matches the
 * fulfillment type; the declared intents are known, unique, and cover what the plan's Promise needs.
 */
export function promisePlanAbiChecks(plan: IrAsyncFunctionPlan, report: PlanAbiReport): PlanAbiChecks {
  return {
    abi: () => verifyCanonicalPromiseAbi(plan, report),
    resolve: (state, values) => verifyResolveOperand(plan.abi.fulfillmentType, "Promise", state, values, report),
    runtimeIntents: () =>
      verifyRuntimeIntentSet(
        plan,
        { name: "semantic async", admits: isAsyncRuntimeFeature },
        requiredRuntimeIntents(plan),
        report,
      ),
  };
}

export function sortPromiseRuntimeIntents(intents: readonly IrAsyncRuntimeIntent[]): IrAsyncRuntimeIntent[] {
  return [...intents].sort(
    (left, right) =>
      (runtimeIntentRank.get(left) ?? Number.MAX_SAFE_INTEGER) -
        (runtimeIntentRank.get(right) ?? Number.MAX_SAFE_INTEGER) || String(left).localeCompare(String(right)),
  );
}
