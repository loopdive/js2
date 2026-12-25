// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Control and data flow of a resumable plan: the edges between states and the
 * single liveness that producers and the verifier share.
 */

import { collectUses, forEachInstrDeep, type IrValueId } from "../core/nodes.js";
import {
  handlerReturnEntry,
  suspendOperand,
  type IrAsyncHandler,
  type IrAsyncHandlerId,
  type IrAsyncPlan,
  type IrAsyncPlanValue,
  type IrAsyncSpillUpdate,
  type IrAsyncState,
  type IrAsyncStateId,
  type IrAsyncTerminator,
} from "../core/async-plan.js";

interface StateLiveness {
  readonly defs: ReadonlySet<IrValueId>;
  readonly usesBeforeDef: ReadonlySet<IrValueId>;
}

export interface StateEdge {
  readonly target: IrAsyncStateId;
  readonly source: "control" | "fulfilled" | "rejected" | "returned";
  /** Value materialized by this edge and therefore not spilled by its source. */
  readonly boundValue?: IrValueId;
}

export function sameValueSet(left: ReadonlySet<IrValueId>, right: ReadonlySet<IrValueId>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

export function terminatorUses(terminator: IrAsyncTerminator): readonly IrValueId[] {
  switch (terminator.kind) {
    case "suspend":
      return [suspendOperand(terminator)];
    case "branch":
      return [terminator.condition];
    case "resolve":
      return terminator.value === undefined ? [] : [terminator.value];
    case "reject":
      return [terminator.reason];
    case "goto":
    case "complete":
      return [];
  }
}

export function stateUpdates(state: IrAsyncState): readonly IrAsyncSpillUpdate[] {
  return state.updates ?? [];
}

function updateMap(state: IrAsyncState): ReadonlyMap<IrValueId, IrValueId> {
  return new Map(stateUpdates(state).map((update) => [update.target, update.value] as const));
}

function terminatorEdges(
  terminator: IrAsyncTerminator,
  handlers: ReadonlyMap<IrAsyncHandlerId, IrAsyncHandler>,
): StateEdge[] {
  switch (terminator.kind) {
    case "goto":
      return [{ target: terminator.target, source: "control" }];
    case "branch":
      return [
        { target: terminator.ifTrue, source: "control" },
        { target: terminator.ifFalse, source: "control" },
      ];
    case "suspend": {
      const edges: StateEdge[] = [
        { target: terminator.resume.state, source: "fulfilled", boundValue: terminator.resume.value },
      ];
      if (terminator.rejected.kind === "handler") {
        const handler = handlers.get(terminator.rejected.handler);
        if (handler) edges.push({ target: handler.entry, source: "rejected" });
        const returned = handlerReturnEntry(handlers, terminator.rejected.handler);
        if (returned !== undefined) edges.push({ target: returned, source: "returned" });
      }
      return edges;
    }
    case "resolve":
    case "reject":
    case "complete":
      return [];
  }
}

/** A state's edges: its terminator's, and (#8137) the edge to its handler a throw from its body takes. */
export function stateEdges(
  state: IrAsyncState,
  handlers: ReadonlyMap<IrAsyncHandlerId, IrAsyncHandler>,
): readonly StateEdge[] {
  const edges = terminatorEdges(state.terminator, handlers);
  const handler = state.handler === undefined ? undefined : handlers.get(state.handler);
  if (handler) edges.push({ target: handler.entry, source: "rejected" });
  return edges;
}

function stateLiveness(state: IrAsyncState, isEntry: boolean, params: readonly IrAsyncPlanValue[]): StateLiveness {
  const defs = new Set<IrValueId>();
  if (isEntry) for (const param of params) defs.add(param.value);
  if (state.resume) defs.add(state.resume.value);
  for (const instr of state.body) {
    forEachInstrDeep(instr, (nested) => {
      if (nested.result !== null) defs.add(nested.result);
    });
  }
  const usesBeforeDef = new Set<IrValueId>();
  for (const instr of state.body) {
    for (const value of collectUses(instr, { deep: true })) {
      if (!defs.has(value)) usesBeforeDef.add(value);
    }
  }
  const updatedTargets = new Set<IrValueId>();
  for (const update of stateUpdates(state)) {
    updatedTargets.add(update.target);
    if (!defs.has(update.value)) usesBeforeDef.add(update.value);
  }
  for (const value of terminatorUses(state.terminator)) {
    if (!defs.has(value) && !updatedTargets.has(value)) usesBeforeDef.add(value);
  }
  return { defs, usesBeforeDef };
}

/** The part of a plan that liveness reads. A producer passes its states with `live: []` and fills them from the result. */
type IrAsyncPlanGraph = Pick<IrAsyncPlan, "entry" | "params" | "states">;

/**
 * The values live on entry to each state, keyed by state id. This is the single
 * liveness of the plan: producers derive each suspend's `live` set from it, and
 * the verifier requires the declared sets to equal it. `handlers` is the plan's
 * handler table, first declaration wins. State ids must be unique: liveness is
 * keyed by id, so duplicates with different edges keep the fixpoint from
 * settling (#7855); the verifier calls this only once it found none.
 */
export function asyncPlanLiveIn(
  plan: IrAsyncPlanGraph,
  handlers: ReadonlyMap<IrAsyncHandlerId, IrAsyncHandler>,
): ReadonlyMap<IrAsyncStateId, ReadonlySet<IrValueId>> {
  const livenessByState = new Map<IrAsyncStateId, StateLiveness>();
  for (const state of plan.states) {
    livenessByState.set(state.id, stateLiveness(state, state.id === plan.entry, plan.params));
  }
  const liveIn = new Map<IrAsyncStateId, ReadonlySet<IrValueId>>();
  for (const state of plan.states) liveIn.set(state.id, new Set(livenessByState.get(state.id)!.usesBeforeDef));
  let changed = true;
  while (changed) {
    changed = false;
    for (let index = plan.states.length - 1; index >= 0; index--) {
      const state = plan.states[index]!;
      const local = livenessByState.get(state.id)!;
      const liveOut = new Set<IrValueId>();
      const updates = updateMap(state);
      for (const edge of stateEdges(state, handlers)) {
        for (const value of liveIn.get(edge.target) ?? []) {
          if (value === edge.boundValue) continue;
          liveOut.add(updates.get(value) ?? value);
        }
      }
      const next = new Set(local.usesBeforeDef);
      for (const value of liveOut) if (!local.defs.has(value)) next.add(value);
      if (!sameValueSet(next, liveIn.get(state.id)!)) {
        liveIn.set(state.id, next);
        changed = true;
      }
    }
  }
  return liveIn;
}

/** The values a frame must keep for a handler's catch entry: live into it, but the thrown value, which it binds. */
export function handlerLiveValues(
  { entry }: Pick<IrAsyncHandler, "entry">,
  states: readonly IrAsyncState[],
  liveIn: ReadonlyMap<IrAsyncStateId, ReadonlySet<IrValueId>>,
): Set<IrValueId> {
  const thrown = states.find((state) => state.id === entry)?.resume?.value;
  return new Set([...(liveIn.get(entry) ?? [])].filter((value) => value !== thrown));
}

/** The values a suspending state must keep in its frame: live into a successor and not bound by that edge. */
export function suspendLiveValues(
  state: IrAsyncState,
  liveIn: ReadonlyMap<IrAsyncStateId, ReadonlySet<IrValueId>>,
  handlers: ReadonlyMap<IrAsyncHandlerId, IrAsyncHandler>,
): Set<IrValueId> {
  const live = new Set<IrValueId>();
  for (const edge of stateEdges(state, handlers)) {
    for (const value of liveIn.get(edge.target) ?? []) if (value !== edge.boundValue) live.add(value);
  }
  return live;
}
