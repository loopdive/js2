// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Backend-neutral resumable plan: an async function's or (#7850) a sync
 * generator's suspension graph.
 *
 * This is the preparation boundary needed by #1042/#1373b: source analysis
 * produces one immutable state graph and every resumable backend consumes that
 * graph. The contract deliberately contains only structural IR identities,
 * IR values/types/instructions, and semantic runtime intents. It has
 * no TypeScript AST, checker, codegen context, callbacks, target selection, or
 * concrete Wasm indices.
 *
 * This slice defines and verifies the contract only. Production routing stays
 * unchanged until a later slice teaches the existing async frame engine to
 * consume an IrAsyncPlan.
 */

import type { SuspensionMark } from "../../shared/contracts/frame-auxiliaries.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { AsyncRuntimeFeature } from "./async-intents.js";
import type { IrInstr, IrValueId, IrSiteId } from "./nodes.js";
import type { IrType } from "./types.js";

export type IrAsyncStateId = number & { readonly __brand: "IrAsyncStateId" };

export type IrAsyncHandlerId = number & { readonly __brand: "IrAsyncHandlerId" };

/** One ABI for every prepared async function: callers always receive a Promise. */
export interface IrCanonicalPromiseAbi {
  readonly kind: "canonical-promise";
  readonly version: 1;
  readonly fulfillmentType: IrType | null;
  readonly rejectionType: "dynamic";
  readonly consumerContract: "promise-only";
  readonly settlementTiming: "always-async";
}

/**
 * The ABI of a sync generator plan: callers receive a generator object. `returnType` is the return completion's value
 * type (`{value, done: true}`); null means an `undefined` completion value.
 */
export interface IrGeneratorAbi {
  readonly kind: "generator-object";
  readonly version: 1;
  readonly returnType: IrType | null;
}

/** Semantic requirements. A backend selects providers only after preparation. */
export type IrAsyncRuntimeIntent = AsyncRuntimeFeature;

export interface IrAsyncPlanValue {
  readonly value: IrValueId;
  readonly type: IrType;
}

export type IrAsyncSpillStorage = "ssa" | "slot" | "ref-cell" | "receiver";

/**
 * One typed frame entry. The value identity is semantic; a backend chooses the
 * concrete field/local representation after the whole program ABI is sealed.
 */
export interface IrAsyncSpill {
  readonly value: IrValueId;
  readonly type: IrType;
  readonly storage: IrAsyncSpillStorage;
}

export interface IrAsyncResumeValue {
  /** Successor-defined result of the preceding fulfillment/rejection edge. */
  readonly value: IrValueId;
  readonly type: IrType;
  /** (#8137) `returned`: a generator's `return(v)`, delivered at a handler's return entry. */
  readonly source: "fulfilled" | "rejected" | "returned";
}

/**
 * A typed assignment to a frame carrier performed after the state body and
 * before its terminator. This is the backend-neutral phi/update boundary for
 * loop-carried values: `value` remains ordinary SSA while `target` names the
 * stable spill identity observed by successor states.
 */
export interface IrAsyncSpillUpdate {
  readonly site?: IrSiteId;
  readonly target: IrValueId;
  readonly value: IrValueId;
}

export interface IrAsyncState {
  readonly id: IrAsyncStateId;
  /** At most one scheduler-delivered value is bound when this state begins. */
  readonly resume?: IrAsyncResumeValue;
  readonly body: readonly IrInstr[];
  readonly updates?: readonly IrAsyncSpillUpdate[];
  /** (#8137) The handler a throw from this state's body enters; absent: the throw completes the plan. */
  readonly handler?: IrAsyncHandlerId;
  readonly terminator: IrAsyncTerminator;
}

/**
 * A protected region's handler: a throw inside the region enters `entry`, which binds the thrown value. (#8137) In a
 * generator plan, a `return(v)` delivered at a resume inside the region enters the `returnEntry` of the innermost
 * handler that has one (a `finally`, which runs before the generator completes), binding `v`; with none, the generator
 * completes with `v`.
 *
 * `live` are the values the catch entry needs beside the thrown one. A frame keeps them where a suspend's are, written
 * as they are defined: from locals, each would reach the entry over the exception edge of every call in the region, and
 * an engine's compile time grows with their product.
 */
export interface IrAsyncHandler {
  readonly id: IrAsyncHandlerId;
  readonly kind: "catch";
  readonly entry: IrAsyncStateId;
  readonly returnEntry?: IrAsyncStateId;
  readonly parent: IrAsyncHandlerId | null;
  readonly live: readonly IrValueId[];
}

interface IrSuspendBase {
  readonly site?: IrSiteId;
  readonly kind: "suspend";
  readonly resume: {
    readonly state: IrAsyncStateId;
    /** Must be the target state's fulfilled resume value. */
    readonly value: IrValueId;
  };
  readonly rejected: { readonly kind: "handler"; readonly handler: IrAsyncHandlerId } | { readonly kind: "reject" };
  /** Exact values that must survive while the activation is suspended. */
  readonly live: readonly IrValueId[];
}

/** An `await`; async plans only. Its JSON has no `cause`. */
export interface IrAwaitSuspend extends IrSuspendBase {
  readonly cause?: never;
  readonly awaited: IrValueId;
}

/**
 * A `yield`; generator plans only. `next(v)` follows `resume`, `throw(e)` follows `rejected`, (#8137) whose handler is
 * the resumed state's, and `return(v)` enters that handler's return entry ({@link IrAsyncHandler}).
 */
export interface IrYieldSuspend extends IrSuspendBase {
  readonly cause: "yield";
  readonly yielded: IrValueId;
  /**
   * What the step stopped at, where that is no plain `yield`: (#8139) `delegated`, a `yield*`'s, whose `yielded` is the
   * inner iterator's result object, which `next` answers as it is; (#8386) `awaited`, an async generator's `await`.
   */
  readonly mark?: SuspensionMark;
}

/**
 * GeneratorStart (*suspendedStart*): the entry state runs the parameter prologue and ends in exactly one start
 * suspend, whose target binds the ignored first `next` argument. Generator plans only. (#8038) It hands out the
 * generator's function object, whose `prototype` the factory links the new generator object to.
 */
export interface IrStartSuspend extends IrSuspendBase {
  readonly cause: "start";
  readonly functionObject: IrValueId;
}

export type IrAsyncSuspendTerminator = IrAwaitSuspend | IrYieldSuspend | IrStartSuspend;

/** The value a suspend hands out: the awaited or the yielded value, or (#8038) a start's function object. */
export function suspendOperand(terminator: IrAsyncSuspendTerminator): IrValueId {
  switch (terminator.cause) {
    case undefined:
      return terminator.awaited;
    case "yield":
      return terminator.yielded;
    case "start":
      return terminator.functionObject;
  }
}

/**
 * The awaited value of an async frame's suspend. The verifier admits no other cause in an async plan; a frame
 * consumer still refuses one through `refuse`, its own failure path (a frame gap, or a hard error).
 */
export function awaitedOperand(
  terminator: IrAsyncSuspendTerminator,
  refuse: (cause: "yield" | "start") => never,
): IrValueId {
  return terminator.cause === undefined ? terminator.awaited : refuse(terminator.cause);
}

/**
 * The outbound value of a frame's suspend, by plan kind: an async plan's awaited value, or a generator's yielded value
 * or (#8038) its start's function object. The verifier admits no other cause; a frame consumer still refuses one through
 * `refuse`, its own failure path.
 */
export function planSuspendOperand(
  kind: IrAsyncPlan["kind"],
  terminator: IrAsyncSuspendTerminator,
  refuse: (cause: "await" | "yield" | "start") => never,
): IrValueId {
  if (kind === "async-function") return awaitedOperand(terminator, refuse);
  return terminator.cause === undefined ? refuse("await") : suspendOperand(terminator);
}

/**
 * (#8137) The innermost handler of `handler`'s region or of a region around it (its parent chain) that `matches`. A
 * parent cycle, which the verifier reports after it has asked for its states' edges, ends the walk.
 */
export function enclosingHandler<Id, H extends { readonly parent: Id | null }>(
  lookup: (id: Id) => H | undefined,
  handler: Id | null,
  matches: (handler: H) => boolean,
): H | undefined {
  const visited = new Set<Id>();
  for (let cursor = handler; cursor !== null && !visited.has(cursor); ) {
    visited.add(cursor);
    const current = lookup(cursor);
    if (!current) return undefined;
    if (matches(current)) return current;
    cursor = current.parent;
  }
  return undefined;
}

/** (#8137) The return entry a generator's `return(v)` enters inside `handler`'s region: its own or an ancestor's. */
export function handlerReturnEntry(
  handlers: ReadonlyMap<IrAsyncHandlerId, IrAsyncHandler>,
  handler: IrAsyncHandlerId | null | undefined,
): IrAsyncStateId | undefined {
  return enclosingHandler(
    (id) => handlers.get(id),
    handler ?? null,
    (candidate) => candidate.returnEntry !== undefined,
  )?.returnEntry;
}

/** (#8137) The states a native frame enters from its fields, which restore what is kept there. */
export interface FrameEntries {
  /** The states a resume or a `return(v)` enters. */
  readonly resumed: ReadonlySet<IrAsyncStateId>;
  /** Each state so entered with the live values of the suspends that enter it, each catch entry with its handler's. */
  readonly restores: ReadonlyMap<IrAsyncStateId, ReadonlySet<IrValueId>>;
  /** Each resumed state at which a `return(v)` enters a return entry, and that entry. */
  readonly returnTo: ReadonlyMap<IrAsyncStateId, IrAsyncStateId>;
  /** The suspends whose resumed state does not bind the resumed value from the fulfilled edge, as a frame resumes. */
  readonly unsupported: readonly IrAsyncStateId[];
}

export function frameEntries(plan: IrAsyncPlan): FrameEntries {
  const handlers = new Map(plan.handlers.map((handler) => [handler.id, handler] as const));
  const states = new Map(plan.states.map((state) => [state.id, state] as const));
  const restores = new Map<IrAsyncStateId, Set<IrValueId>>();
  const resumed = new Set<IrAsyncStateId>();
  const returnTo = new Map<IrAsyncStateId, IrAsyncStateId>();
  const unsupported: IrAsyncStateId[] = [];
  const restoreAt = (state: IrAsyncStateId, live: readonly IrValueId[]): void => {
    const restore = restores.get(state) ?? new Set<IrValueId>();
    for (const value of live) restore.add(value);
    restores.set(state, restore);
  };
  const resumeAt = (state: IrAsyncStateId, live: readonly IrValueId[]): void => {
    resumed.add(state);
    restoreAt(state, live);
  };
  for (const { entry, live } of plan.handlers) restoreAt(entry, live);
  for (const { id, terminator } of plan.states) {
    if (terminator.kind !== "suspend") continue;
    const next = states.get(terminator.resume.state);
    if (next?.resume?.source !== "fulfilled" || next.resume.value !== terminator.resume.value) unsupported.push(id);
    resumeAt(terminator.resume.state, terminator.live);
    const returned = handlerReturnEntry(handlers, next?.handler);
    if (returned === undefined) continue;
    returnTo.set(terminator.resume.state, returned);
    resumeAt(returned, terminator.live);
  }
  return { resumed, restores, returnTo, unsupported };
}

/**
 * (#8137) Whether a frame binds `state`'s resumed value: a suspend enters each resume state but a catch entry, which
 * continues the activation that threw.
 */
export function frameBindsResume(state: IrAsyncState, entries: FrameEntries): boolean {
  return !state.resume || (state.resume.source === "rejected") !== entries.resumed.has(state.id);
}

export interface IrAsyncGotoTerminator {
  readonly site?: IrSiteId;
  readonly kind: "goto";
  readonly target: IrAsyncStateId;
}

export interface IrAsyncBranchTerminator {
  readonly site?: IrSiteId;
  readonly kind: "branch";
  readonly condition: IrValueId;
  readonly ifTrue: IrAsyncStateId;
  readonly ifFalse: IrAsyncStateId;
}

export interface IrAsyncResolveTerminator {
  readonly site?: IrSiteId;
  readonly kind: "resolve";
  /** Absent for Promise<void>. */
  readonly value?: IrValueId;
}

export interface IrAsyncRejectTerminator {
  readonly site?: IrSiteId;
  readonly kind: "reject";
  readonly reason: IrValueId;
}

export interface IrAsyncCompleteTerminator {
  readonly site?: IrSiteId;
  readonly kind: "complete";
}

export type IrAsyncTerminator =
  | IrAsyncSuspendTerminator
  | IrAsyncGotoTerminator
  | IrAsyncBranchTerminator
  | IrAsyncResolveTerminator
  | IrAsyncRejectTerminator
  | IrAsyncCompleteTerminator;

interface IrAsyncPlanCommon {
  readonly schemaVersion: 1;
  readonly ownerUnitId: IrUnitId;
  readonly entry: IrAsyncStateId;
  readonly params: readonly IrAsyncPlanValue[];
  /** Exhaustive value/type table, including params, resumes, and body defs. */
  readonly values: readonly IrAsyncPlanValue[];
  readonly spills: readonly IrAsyncSpill[];
  readonly states: readonly IrAsyncState[];
  readonly handlers: readonly IrAsyncHandler[];
  readonly runtimeIntents: readonly IrAsyncRuntimeIntent[];
}

export interface IrAsyncFunctionPlan extends IrAsyncPlanCommon {
  readonly kind: "async-function";
  readonly abi: IrCanonicalPromiseAbi;
}

/** A sync generator: `resolve` is the return completion and `reject` the throw completion. */
export interface IrGeneratorPlan extends IrAsyncPlanCommon {
  readonly kind: "generator";
  readonly abi: IrGeneratorAbi;
}

export type IrAsyncPlan = IrAsyncFunctionPlan | IrGeneratorPlan;

/** The `funcKind` of each plan kind's owner: the one pairing of the two. */
export const PLAN_FUNC_KIND = { "async-function": "async", generator: "generator" } as const;

/** The value type a plan completes with: the Promise fulfillment or the generator's return value. */
export function irAsyncPlanCompletionType(plan: IrAsyncPlan): IrType | null {
  return plan.kind === "async-function" ? plan.abi.fulfillmentType : plan.abi.returnType;
}

/** Invariant codes of the plan verifier (`analysis/async-plan.ts` and the Promise and generator ABI checks it calls). */
export type IrAsyncPlanInvariantCode =
  | "forbidden-data"
  | "invalid-owner"
  | "invalid-abi"
  | "duplicate-value"
  | "unknown-value"
  | "value-type-mismatch"
  | "missing-value-definition"
  | "duplicate-value-definition"
  | "duplicate-spill"
  | "missing-spill"
  | "unused-spill"
  | "unknown-spill-update"
  | "duplicate-spill-update"
  | "spill-update-type-mismatch"
  | "invalid-spill-update"
  | "duplicate-state"
  | "unknown-state"
  | "unreachable-state"
  | "invalid-resume"
  | "invalid-suspend"
  | "unlowered-async-control"
  | "duplicate-handler"
  | "unknown-handler"
  | "handler-cycle"
  | "invalid-handler"
  | "unknown-runtime-intent"
  | "duplicate-runtime-intent"
  | "missing-runtime-intent"
  | "liveness-mismatch";
