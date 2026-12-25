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

import { bytesDigest } from "../../shared/contracts/text-digest.js";
import { collectUses, forEachInstrDeep, type IrInstr, type IrValueId } from "../core/nodes.js";
import { irTypeEquals, type IrType } from "../core/types.js";
import {
  asyncPlanLiveIn,
  handlerLiveValues,
  sameValueSet,
  suspendLiveValues,
  stateEdges,
  stateUpdates,
  terminatorUses,
  type StateEdge,
} from "./async-plan-graph.js";
import { promisePlanAbiChecks, sortPromiseRuntimeIntents, type PlanAbiReport } from "./promise-plan-abi.js";
import { generatorPlanAbiChecks, verifySuspendCauses } from "./generator-plan-abi.js";
export { canonicalPromiseAbi, irAsyncPlanNeedsNumberBridge } from "./promise-plan-abi.js";
export { awaitedOperand } from "../core/async-plan.js";
import type {
  IrAsyncStateId,
  IrAsyncHandlerId,
  IrAsyncPlanInvariantCode,
  IrAsyncSpill,
  IrAsyncState,
  IrAsyncHandler,
  IrAsyncPlan,
} from "../core/async-plan.js";
export type {
  IrAsyncStateId,
  IrAsyncHandlerId,
  IrAsyncPlanInvariantCode,
  IrCanonicalPromiseAbi,
  IrAsyncRuntimeIntent,
  IrAsyncPlanValue,
  IrAsyncSpillStorage,
  IrAsyncSpill,
  IrAsyncResumeValue,
  IrAsyncSpillUpdate,
  IrAsyncState,
  IrAsyncHandler,
  IrAsyncSuspendTerminator,
  IrAsyncGotoTerminator,
  IrAsyncBranchTerminator,
  IrAsyncResolveTerminator,
  IrAsyncRejectTerminator,
  IrAsyncCompleteTerminator,
  IrAsyncTerminator,
  IrAsyncPlan,
} from "../core/async-plan.js";

export function asAsyncStateId(value: number): IrAsyncStateId {
  return value as IrAsyncStateId;
}

export function asAsyncHandlerId(value: number): IrAsyncHandlerId {
  return value as IrAsyncHandlerId;
}

export interface IrAsyncPlanVerifyError {
  readonly code: IrAsyncPlanInvariantCode;
  readonly message: string;
  readonly path?: string;
  readonly state?: IrAsyncStateId;
}

export class IrAsyncPlanInvariantError extends Error {
  constructor(readonly errors: readonly IrAsyncPlanVerifyError[]) {
    super(errors.map((error) => `${error.code}: ${error.message}`).join("\n"));
    this.name = "IrAsyncPlanInvariantError";
  }
}

/** Source-level suspending control a producer must turn into plan terminators. */
const UNLOWERED_SUSPENDING_CONTROL: ReadonlySet<IrInstr["kind"]> = new Set([
  "await",
  "async.return",
  "async.throw",
  "gen.start",
  "gen.yield",
]);

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function compareNumber(a: number, b: number): number {
  return a - b;
}

function describeValues(values: ReadonlySet<IrValueId>): string {
  return `[${[...values].map(Number).sort(compareNumber).join(", ")}]`;
}

function addPurityError(errors: IrAsyncPlanVerifyError[], path: string, message: string): void {
  errors.push({ code: "forbidden-data", path, message });
}

function verifyPureData(value: unknown, errors: IrAsyncPlanVerifyError[]): void {
  const active = new Set<object>();
  /** (#9115) A type that names its class: the backend resolves the name, and its index is a placeholder. */
  const namesItsClass = (record: Record<string, unknown>): boolean => record.kind === "val" && "typeRef" in record;
  const visit = (candidate: unknown, path: string): void => {
    if (candidate === null || typeof candidate === "string" || typeof candidate === "boolean") return;
    if (typeof candidate === "number") {
      if (!Number.isFinite(candidate)) addPurityError(errors, path, "non-finite numbers are not canonical plan data");
      return;
    }
    if (typeof candidate === "bigint") return;
    if (candidate === undefined || typeof candidate === "function" || typeof candidate === "symbol") {
      addPurityError(errors, path, `contains non-data value ${typeof candidate}`);
      return;
    }
    if (typeof candidate !== "object") {
      addPurityError(errors, path, `contains unsupported ${typeof candidate}`);
      return;
    }
    if (active.has(candidate)) {
      addPurityError(errors, path, "contains a cycle");
      return;
    }
    active.add(candidate);
    if (Array.isArray(candidate)) {
      for (let index = 0; index < candidate.length; index++) visit(candidate[index], `${path}[${index}]`);
      active.delete(candidate);
      return;
    }
    const prototype = Object.getPrototypeOf(candidate);
    if (prototype !== Object.prototype && prototype !== null) {
      addPurityError(errors, path, `contains mutable/non-IR ${prototype?.constructor?.name ?? "object"}`);
      active.delete(candidate);
      return;
    }
    const record = candidate as Record<string, unknown>;
    if (record.kind === "raw.wasm") addPurityError(errors, path, "contains raw Wasm instructions");
    if (typeof record.kind === "number" && typeof record.pos === "number" && typeof record.end === "number") {
      addPurityError(errors, path, "contains a TypeScript AST node");
    }
    for (const key of Object.keys(record)) {
      if (key === "val" && namesItsClass(record)) continue;
      const childPath = `${path}.${key}`;
      if (
        key === "emit" ||
        key === "postDeliverEmit" ||
        key === "ctx" ||
        key === "fctx" ||
        key === "checker" ||
        key === "declaration" ||
        key === "sourceNode" ||
        key === "backend" ||
        key === "wasmType" ||
        key === "valType" ||
        /(?:func|type|global|local|field)(?:Idx|Index)$/i.test(key)
      ) {
        addPurityError(errors, childPath, `property ${key} crosses the async-plan boundary`);
      }
      if (
        key === "target" &&
        typeof record[key] === "string" &&
        ["gc", "standalone", "wasi", "linear"].includes(record[key])
      ) {
        addPurityError(errors, childPath, "target selection belongs to backend lowering");
      }
      visit(record[key], childPath);
    }
    active.delete(candidate);
  };
  visit(value, "$plan");
}

function addError(
  errors: IrAsyncPlanVerifyError[],
  code: IrAsyncPlanInvariantCode,
  message: string,
  state?: IrAsyncStateId,
): void {
  errors.push({ code, message, ...(state === undefined ? {} : { state }) });
}

type AsyncValueChecker = (value: IrValueId, owner: string, state?: IrAsyncStateId) => IrType | undefined;

function verifyResumeIncomingEdges(
  plan: IrAsyncPlan,
  handlers: ReadonlyMap<IrAsyncHandlerId, IrAsyncHandler>,
  errors: IrAsyncPlanVerifyError[],
): void {
  const incomingEdges = new Map<IrAsyncStateId, StateEdge[]>();
  for (const source of plan.states) {
    for (const edge of stateEdges(source, handlers)) {
      const incoming = incomingEdges.get(edge.target) ?? [];
      incoming.push(edge);
      incomingEdges.set(edge.target, incoming);
    }
  }
  for (const state of plan.states) {
    if (!state.resume) continue;
    for (const edge of incomingEdges.get(state.id) ?? []) {
      const matchingSource = edge.source === state.resume.source;
      const matchingValue = edge.source !== "fulfilled" || edge.boundValue === state.resume.value;
      if (!matchingSource || !matchingValue) {
        addError(
          errors,
          "invalid-resume",
          `state ${state.id} resume binding is reachable from an incompatible ${edge.source} edge`,
          state.id,
        );
      }
    }
  }
}

function verifySpillUpdates(
  plan: IrAsyncPlan,
  values: ReadonlyMap<IrValueId, IrType>,
  spillByValue: ReadonlyMap<IrValueId, IrAsyncSpill>,
  checkValue: AsyncValueChecker,
  errors: IrAsyncPlanVerifyError[],
): void {
  const paramValues = new Set(plan.params.map((param) => param.value));
  const resumeValues = new Set(plan.states.flatMap((state) => (state.resume ? [state.resume.value] : [])));
  for (const state of plan.states) {
    const updates = stateUpdates(state);
    const allUpdatedTargets = new Set(updates.map((update) => update.target));
    const updatedTargets = new Set<IrValueId>();
    for (const update of updates) {
      const targetType = values.get(update.target);
      const sourceType = checkValue(update.value, `state ${state.id} spill update`, state.id);
      if (!spillByValue.has(update.target)) {
        addError(
          errors,
          "unknown-spill-update",
          `state ${state.id} updates value ${update.target}, which is not a frame spill`,
          state.id,
        );
      }
      if (updatedTargets.has(update.target)) {
        addError(
          errors,
          "duplicate-spill-update",
          `state ${state.id} updates spill ${update.target} more than once`,
          state.id,
        );
      }
      updatedTargets.add(update.target);
      if (paramValues.has(update.target)) {
        addError(
          errors,
          "invalid-spill-update",
          `state ${state.id} updates parameter spill ${update.target}; immutable parameter carriers cannot be phi targets`,
          state.id,
        );
      }
      if (resumeValues.has(update.target)) {
        addError(
          errors,
          "invalid-spill-update",
          `state ${state.id} updates resume value ${update.target}, which its resumption defines`,
          state.id,
        );
      }
      if (allUpdatedTargets.has(update.value)) {
        addError(
          errors,
          "invalid-spill-update",
          `state ${state.id} update for spill ${update.target} depends on simultaneously updated spill ${update.value}`,
          state.id,
        );
      }
      if (targetType && sourceType && !irTypeEquals(targetType, sourceType)) {
        addError(
          errors,
          "spill-update-type-mismatch",
          `state ${state.id} update source ${update.value} does not match spill ${update.target}`,
          state.id,
        );
      }
    }
  }
}

/** (#8128) The values `updates` write: phis, which need no other definition. */
function phiValues(plan: IrAsyncPlan): Set<IrValueId> {
  return new Set(plan.states.flatMap((state) => stateUpdates(state).map(({ target }) => target)));
}

/**
 * Each suspend declares exactly its live-out values, each handler its entry's live-in ones, and the spill table holds
 * exactly those and (#8128) the phis, which `updates` write.
 */
function verifyLiveSpills(
  plan: IrAsyncPlan,
  handlers: ReadonlyMap<IrAsyncHandlerId, IrAsyncHandler>,
  spillByValue: ReadonlyMap<IrValueId, IrAsyncSpill>,
  checkValue: AsyncValueChecker,
  errors: IrAsyncPlanVerifyError[],
): void {
  const liveIn = asyncPlanLiveIn(plan, handlers);
  const params = new Set(plan.params.map((param) => param.value));
  for (const value of liveIn.get(plan.entry) ?? [])
    if (!params.has(value))
      addError(errors, "missing-value-definition", `value ${value} is live into the entry state`, plan.entry);

  const requiredSpills = phiValues(plan);
  const compare = (
    owner: string,
    live: readonly IrValueId[],
    expected: Set<IrValueId>,
    state: IrAsyncStateId,
  ): void => {
    const declared = new Set(live);
    if (declared.size !== live.length)
      addError(errors, "liveness-mismatch", `${owner} declares duplicate live values`, state);
    for (const value of declared) checkValue(value, `${owner} liveness`, state);
    if (!sameValueSet(expected, declared)) {
      const message = `${owner} live set ${describeValues(declared)} must equal ${describeValues(expected)}`;
      addError(errors, "liveness-mismatch", message, state);
    }
    for (const value of expected) requiredSpills.add(value);
  };
  for (const state of plan.states)
    if (state.terminator.kind === "suspend")
      compare(`state ${state.id}`, state.terminator.live, suspendLiveValues(state, liveIn, handlers), state.id);
  for (const handler of plan.handlers)
    compare(`handler ${handler.id}`, handler.live, handlerLiveValues(handler, plan.states, liveIn), handler.entry);
  for (const value of requiredSpills) {
    if (!spillByValue.has(value)) addError(errors, "missing-spill", `live value ${value} has no frame spill`);
  }
  for (const value of spillByValue.keys()) {
    if (!requiredSpills.has(value))
      addError(
        errors,
        "unused-spill",
        `spill value ${value} is neither updated nor live across a suspension or into a handler`,
      );
  }
}

/**
 * Verify the complete plan graph. Unknown/malformed data is always an
 * invariant; there is no fallback policy at this boundary.
 */
export function verifyIrAsyncPlan(plan: IrAsyncPlan): readonly IrAsyncPlanVerifyError[] {
  const errors: IrAsyncPlanVerifyError[] = [];
  const report: PlanAbiReport = (code, message, state) => addError(errors, code, message, state);
  verifyPureData(plan, errors);
  if (plan.schemaVersion !== 1 || (plan.kind !== "async-function" && plan.kind !== "generator")) {
    addError(errors, "invalid-abi", "unsupported async-plan schema or callable kind");
  }
  if (typeof plan.ownerUnitId !== "string" || !plan.ownerUnitId.startsWith("ir-unit:v1:")) {
    addError(errors, "invalid-owner", "ownerUnitId must be a structural IrUnitId");
  }
  const abiChecks =
    plan.kind === "generator" ? generatorPlanAbiChecks(plan, report) : promisePlanAbiChecks(plan, report);
  abiChecks.abi();
  verifySuspendCauses(plan, report);

  const values = new Map<IrValueId, IrType>();
  for (const entry of plan.values) {
    if (values.has(entry.value)) addError(errors, "duplicate-value", `value ${entry.value} is declared more than once`);
    else values.set(entry.value, entry.type);
  }
  const definitions = new Map<IrValueId, string>();
  const define = (value: IrValueId, owner: string): void => {
    const previous = definitions.get(value);
    if (previous) {
      addError(errors, "duplicate-value-definition", `value ${value} is defined by ${previous} and ${owner}`);
    } else {
      definitions.set(value, owner);
    }
  };
  const checkValue = (value: IrValueId, owner: string, state?: IrAsyncStateId): IrType | undefined => {
    const type = values.get(value);
    if (!type) addError(errors, "unknown-value", `${owner} references undeclared value ${value}`, state);
    return type;
  };
  for (const param of plan.params) {
    const type = checkValue(param.value, "parameter");
    if (type && !irTypeEquals(type, param.type)) {
      addError(errors, "value-type-mismatch", `parameter ${param.value} type does not match the value table`);
    }
    define(param.value, "parameter");
  }

  const handlers = new Map<IrAsyncHandlerId, IrAsyncHandler>();
  for (const handler of plan.handlers) {
    if (!isNonNegativeSafeInteger(handler.id)) {
      addError(errors, "unknown-handler", `handler id ${handler.id} is invalid`);
    }
    if (handlers.has(handler.id))
      addError(errors, "duplicate-handler", `handler ${handler.id} is declared more than once`);
    else handlers.set(handler.id, handler);
  }
  const states = new Map<IrAsyncStateId, IrAsyncState>();
  let duplicateStates = false;
  for (const state of plan.states) {
    if (!isNonNegativeSafeInteger(state.id)) addError(errors, "unknown-state", `state id ${state.id} is invalid`);
    if (states.has(state.id)) {
      duplicateStates = true;
      addError(errors, "duplicate-state", `state ${state.id} is declared more than once`);
    } else states.set(state.id, state);
  }
  if (!states.has(plan.entry)) addError(errors, "unknown-state", `entry state ${plan.entry} is not declared`);
  if (states.get(plan.entry)?.resume) {
    addError(errors, "invalid-resume", `entry state ${plan.entry} cannot bind a resume value`, plan.entry);
  }

  for (const state of plan.states) {
    if (state.resume) {
      const type = checkValue(state.resume.value, `state ${state.id} resume`, state.id);
      if (type && !irTypeEquals(type, state.resume.type)) {
        addError(
          errors,
          "value-type-mismatch",
          `state ${state.id} resume type does not match value ${state.resume.value}`,
          state.id,
        );
      }
      define(state.resume.value, `state ${state.id} resume`);
    }
    for (const instr of state.body) {
      for (const use of collectUses(instr, { deep: true })) checkValue(use, `state ${state.id} body`, state.id);
      forEachInstrDeep(instr, (nested) => {
        if (UNLOWERED_SUSPENDING_CONTROL.has(nested.kind)) {
          addError(
            errors,
            "unlowered-async-control",
            `state ${state.id} contains ${nested.kind}; async control must be represented by a plan terminator`,
            state.id,
          );
        }
        if (nested.result === null) return;
        const type = checkValue(nested.result, `state ${state.id} result`, state.id);
        if (type && nested.resultType && !irTypeEquals(type, nested.resultType)) {
          addError(
            errors,
            "value-type-mismatch",
            `state ${state.id} result ${nested.result} type does not match the value table`,
            state.id,
          );
        }
        define(nested.result, `state ${state.id} body`);
      });
    }
    for (const use of terminatorUses(state.terminator)) checkValue(use, `state ${state.id} terminator`, state.id);
    const terminator = state.terminator;
    if (terminator.kind === "suspend") {
      checkValue(terminator.resume.value, `state ${state.id} resume edge`, state.id);
      const target = states.get(terminator.resume.state);
      if (!target) {
        addError(
          errors,
          "unknown-state",
          `state ${state.id} resumes at unknown state ${terminator.resume.state}`,
          state.id,
        );
      } else if (target.resume?.value !== terminator.resume.value || target.resume.source !== "fulfilled") {
        addError(
          errors,
          "invalid-resume",
          `state ${state.id} resume edge does not match state ${target.id}'s resume binding`,
          state.id,
        );
      }
    }
    if (terminator.kind === "suspend" && terminator.rejected.kind === "handler") {
      if (!handlers.has(terminator.rejected.handler)) {
        addError(
          errors,
          "unknown-handler",
          `state ${state.id} rejects to unknown handler ${terminator.rejected.handler}`,
          state.id,
        );
      }
    }
    // (#8137) A generator's frame delivers `throw(e)` at the resumed state, inside that state's handler.
    if (terminator.kind === "suspend" && plan.kind === "generator") {
      const rejectedTo = terminator.rejected.kind === "handler" ? terminator.rejected.handler : undefined;
      if (rejectedTo !== states.get(terminator.resume.state)?.handler)
        addError(errors, "invalid-suspend", `state ${state.id} rejects outside its resumed state's handler`, state.id);
    }
    if (state.handler !== undefined && !handlers.has(state.handler))
      addError(
        errors,
        "unknown-handler",
        `state ${state.id} is protected by unknown handler ${state.handler}`,
        state.id,
      );
    abiChecks.resolve(state, values);
    for (const edge of stateEdges(state, handlers)) {
      if (!states.has(edge.target)) {
        addError(errors, "unknown-state", `state ${state.id} targets unknown state ${edge.target}`, state.id);
      }
    }
  }

  const phis = phiValues(plan);
  for (const value of values.keys()) {
    if (!definitions.has(value) && !phis.has(value)) {
      addError(
        errors,
        "missing-value-definition",
        `value ${value} has no parameter, resume, instruction or update definition`,
      );
    }
  }

  for (const handler of plan.handlers) {
    const state = states.get(handler.entry);
    if (!state) {
      addError(errors, "unknown-state", `handler ${handler.id} targets unknown state ${handler.entry}`);
    } else if (state.resume?.source !== "rejected") {
      addError(errors, "invalid-handler", `catch handler ${handler.id} must enter a rejected-value state`);
    }
    if (handler.returnEntry !== undefined && plan.kind !== "generator")
      addError(errors, "invalid-handler", `handler ${handler.id} of an async plan has a return entry`);
    else if (handler.returnEntry !== undefined && states.get(handler.returnEntry)?.resume?.source !== "returned")
      addError(errors, "invalid-handler", `handler ${handler.id} must return into a returned-value state`);
    if (handler.parent !== null && !handlers.has(handler.parent)) {
      addError(errors, "unknown-handler", `handler ${handler.id} has unknown parent ${handler.parent}`);
    }
    const visited = new Set<IrAsyncHandlerId>();
    let cursor: IrAsyncHandler | undefined = handler;
    while (cursor && cursor.parent !== null) {
      if (visited.has(cursor.id)) {
        addError(errors, "handler-cycle", `handler ${handler.id} participates in a parent cycle`);
        break;
      }
      visited.add(cursor.id);
      cursor = handlers.get(cursor.parent);
    }
  }

  verifyResumeIncomingEdges(plan, handlers, errors);

  const spillByValue = new Map<IrValueId, IrAsyncSpill>();
  for (const spill of plan.spills) {
    if (spillByValue.has(spill.value))
      addError(errors, "duplicate-spill", `value ${spill.value} has duplicate spill entries`);
    else spillByValue.set(spill.value, spill);
    const type = checkValue(spill.value, "spill");
    if (type && !irTypeEquals(type, spill.type)) {
      addError(errors, "value-type-mismatch", `spill ${spill.value} type does not match the value table`);
    }
  }

  verifySpillUpdates(plan, values, spillByValue, checkValue, errors);

  if (!duplicateStates) verifyLiveSpills(plan, handlers, spillByValue, checkValue, errors);

  if (states.has(plan.entry)) {
    const reachable = new Set<IrAsyncStateId>();
    const work = [plan.entry];
    while (work.length > 0) {
      const stateId = work.pop()!;
      if (reachable.has(stateId)) continue;
      reachable.add(stateId);
      const state = states.get(stateId);
      if (!state) continue;
      for (const edge of stateEdges(state, handlers)) work.push(edge.target);
    }
    for (const state of plan.states) {
      if (!reachable.has(state.id)) addError(errors, "unreachable-state", `state ${state.id} is unreachable`, state.id);
    }
  }

  abiChecks.runtimeIntents();
  return Object.freeze(errors);
}

export function assertIrAsyncPlan(plan: IrAsyncPlan): void {
  const errors = verifyIrAsyncPlan(plan);
  if (errors.length > 0) throw new IrAsyncPlanInvariantError(errors);
}

function clonePlanData(value: unknown, ancestors = new Set<object>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value))
    throw new IrAsyncPlanInvariantError([{ code: "forbidden-data", message: "plan contains a cycle" }]);
  const next = new Set(ancestors).add(value);
  if (Array.isArray(value)) return Object.freeze(value.map((item) => clonePlanData(item, next)));
  const copy: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(value).sort()) copy[key] = clonePlanData((value as Record<string, unknown>)[key], next);
  return Object.freeze(copy);
}

function canonicalPlanInput(plan: IrAsyncPlan): IrAsyncPlan {
  const states = [...plan.states]
    .sort((left, right) => compareNumber(left.id, right.id))
    .map((state) => ({
      ...state,
      ...(state.updates
        ? {
            updates: [...state.updates].sort(
              (left, right) => compareNumber(left.target, right.target) || compareNumber(left.value, right.value),
            ),
          }
        : {}),
      ...(state.terminator.kind === "suspend"
        ? { terminator: { ...state.terminator, live: [...state.terminator.live].sort(compareNumber) } }
        : {}),
    }));
  return {
    ...plan,
    params: [...plan.params],
    values: [...plan.values].sort((left, right) => compareNumber(left.value, right.value)),
    spills: [...plan.spills].sort((left, right) => compareNumber(left.value, right.value)),
    states,
    handlers: [...plan.handlers]
      .sort((left, right) => compareNumber(left.id, right.id))
      .map((handler) => ({ ...handler, live: [...handler.live].sort(compareNumber) })),
    runtimeIntents: sortPromiseRuntimeIntents(plan.runtimeIntents),
  };
}

/** Validate, canonicalize, copy, and deeply freeze one prepared plan. */
export function createIrAsyncPlan(plan: IrAsyncPlan): IrAsyncPlan {
  const canonical = canonicalPlanInput(plan);
  assertIrAsyncPlan(canonical);
  return clonePlanData(canonical) as IrAsyncPlan;
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "bigint") return `{"$bigint":${JSON.stringify(value.toString(10))}}`;
  if (typeof value === "number") {
    if (Object.is(value, -0)) return `{"$number":"-0"}`;
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

/** Target-independent serialization used by readiness and differential gates. */
export function serializeIrAsyncPlan(plan: IrAsyncPlan): string {
  return canonicalJson(createIrAsyncPlan(plan));
}

/** Stable content fingerprint (FNV-1a-64; identity aid, not a security hash). */
export function hashIrAsyncPlan(plan: IrAsyncPlan): string {
  return `ir-async-plan:v1:${bytesDigest(new TextEncoder().encode(serializeIrAsyncPlan(plan)))}`;
}
