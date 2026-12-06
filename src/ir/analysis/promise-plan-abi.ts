// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The canonical Promise ABI of an async plan: its shape, how `resolve`
 * terminators must match it, and which semantic runtime intents it requires.
 * The plan graph itself is verified in `async-plan.ts`; this module holds only
 * what is specific to an async function's Promise.
 */

import { ASYNC_RUNTIME_FEATURES, isAsyncRuntimeFeature } from "../core/async-intents.js";
import type { IrValueId } from "../core/nodes.js";
import { irTypeEquals, type IrType } from "../core/types.js";
import type {
  IrAsyncPlan,
  IrAsyncRuntimeIntent,
  IrAsyncState,
  IrAsyncStateId,
  IrCanonicalPromiseAbi,
} from "../core/async-plan.js";
import type { IrAsyncPlanInvariantCode } from "./async-plan.js";

export type PromisePlanReport = (
  code: Extract<
    IrAsyncPlanInvariantCode,
    | "invalid-abi"
    | "value-type-mismatch"
    | "unknown-runtime-intent"
    | "duplicate-runtime-intent"
    | "missing-runtime-intent"
  >,
  message: string,
  state?: IrAsyncStateId,
) => void;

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

export function verifyCanonicalPromiseAbi(plan: IrAsyncPlan, report: PromisePlanReport): void {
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

/** A `resolve` terminator settles the Promise, so its operand must match the ABI's fulfillment type. */
export function verifyPromiseSettlement(
  plan: IrAsyncPlan,
  state: IrAsyncState,
  values: ReadonlyMap<IrValueId, IrType>,
  report: PromisePlanReport,
): void {
  const terminator = state.terminator;
  if (terminator.kind !== "resolve") return;
  const fulfillmentType = plan.abi.fulfillmentType;
  if (terminator.value === undefined ? fulfillmentType !== null : fulfillmentType === null) {
    report("value-type-mismatch", `state ${state.id} resolve arity does not match its Promise ABI`, state.id);
  } else if (terminator.value !== undefined && fulfillmentType !== null) {
    const valueType = values.get(terminator.value);
    if (valueType && !irTypeEquals(valueType, fulfillmentType)) {
      report("value-type-mismatch", `state ${state.id} resolve type does not match its Promise ABI`, state.id);
    }
  }
}

/** Typed primitive crossings need number boxing/unboxing at the Promise runtime boundary. */
export function irAsyncPlanNeedsNumberBridge(plan: IrAsyncPlan): boolean {
  const types = new Map(plan.values.map(({ value, type }) => [value, type] as const));
  const number = (type: IrType | undefined): boolean => type?.kind === "val" && type.val.kind === "f64";
  return plan.states.some(
    (state) =>
      number(state.resume?.type) ||
      (state.terminator.kind === "suspend" && number(types.get(state.terminator.awaited))) ||
      (state.terminator.kind === "resolve" &&
        state.terminator.value !== undefined &&
        number(types.get(state.terminator.value))),
  );
}

function requiredRuntimeIntents(plan: IrAsyncPlan): ReadonlySet<IrAsyncRuntimeIntent> {
  const required = new Set<IrAsyncRuntimeIntent>(["promise.capability.create"]);
  if (plan.abi.fulfillmentType === null) required.add("value.undefined");
  for (const state of plan.states) {
    const terminator = state.terminator;
    switch (terminator.kind) {
      case "suspend":
        if (
          plan.values.some(
            ({ value, type }) => value === terminator.awaited && type.kind === "val" && type.val.kind === "f64",
          )
        ) {
          required.add("promise.number.bridge");
        }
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

/** The declared runtime intents are known, unique, and cover what the plan's Promise needs. */
export function verifyPromiseRuntimeIntents(plan: IrAsyncPlan, report: PromisePlanReport): void {
  const intents = new Set<IrAsyncRuntimeIntent>();
  for (const intent of plan.runtimeIntents) {
    if (!isAsyncRuntimeFeature(intent)) {
      report("unknown-runtime-intent", `runtime intent ${String(intent)} is not semantic async vocabulary`);
      continue;
    }
    if (intents.has(intent)) report("duplicate-runtime-intent", `runtime intent ${intent} is duplicated`);
    intents.add(intent);
  }
  for (const intent of requiredRuntimeIntents(plan)) {
    if (!intents.has(intent)) report("missing-runtime-intent", `runtime intent ${intent} is required`);
  }
}

export function sortPromiseRuntimeIntents(intents: readonly IrAsyncRuntimeIntent[]): IrAsyncRuntimeIntent[] {
  return [...intents].sort(
    (left, right) =>
      (runtimeIntentRank.get(left) ?? Number.MAX_SAFE_INTEGER) -
        (runtimeIntentRank.get(right) ?? Number.MAX_SAFE_INTEGER) || String(left).localeCompare(String(right)),
  );
}
