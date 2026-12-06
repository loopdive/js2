// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Control and data flow of a resumable plan: the edges between states and the
 * single liveness that producers and the verifier share.
 */

import { collectUses, forEachInstrDeep, type IrValueId } from "../core/nodes.js";
import type {
  IrAsyncHandler,
  IrAsyncHandlerId,
  IrAsyncPlan,
  IrAsyncPlanValue,
  IrAsyncSpillUpdate,
  IrAsyncState,
  IrAsyncStateId,
  IrAsyncTerminator,
} from "../core/async-plan.js";

interface StateLiveness {
  readonly defs: ReadonlySet<IrValueId>;
  readonly usesBeforeDef: ReadonlySet<IrValueId>;
}

export interface StateEdge {
  readonly target: IrAsyncStateId;
  readonly source: "control" | "fulfilled" | "rejected";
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
      return [terminator.awaited];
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

export function stateEdges(
  state: IrAsyncState,
  handlers: ReadonlyMap<IrAsyncHandlerId, IrAsyncHandler>,
): readonly StateEdge[] {
  const terminator = state.terminator;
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
      }
      return edges;
    }
    case "resolve":
    case "reject":
    case "complete":
      return [];
  }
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

/** The plan graph that liveness reads; a producer asks it before it has filled in `live`. */
export type IrAsyncPlanGraph = Pick<IrAsyncPlan, "entry" | "params" | "states" | "handlers">;

/**
 * The values live on entry to each state. This is the single liveness of the
 * resumable plan: producers derive each suspend's `live` set from it, and the
 * verifier requires the declared sets to equal it.
 */
export function asyncPlanLiveIn(plan: IrAsyncPlanGraph): ReadonlyMap<IrAsyncStateId, ReadonlySet<IrValueId>> {
  const handlers = new Map<IrAsyncHandlerId, IrAsyncHandler>();
  for (const handler of plan.handlers) if (!handlers.has(handler.id)) handlers.set(handler.id, handler);
  const local = plan.states.map((state) => stateLiveness(state, state.id === plan.entry, plan.params));
  const liveIn = new Map<IrAsyncStateId, ReadonlySet<IrValueId>>();
  plan.states.forEach((state, index) => liveIn.set(state.id, local[index]!.usesBeforeDef));
  let changed = true;
  while (changed) {
    changed = false;
    for (let index = plan.states.length - 1; index >= 0; index--) {
      const state = plan.states[index]!;
      const liveOut = new Set<IrValueId>();
      const updates = updateMap(state);
      for (const edge of stateEdges(state, handlers)) {
        for (const value of liveIn.get(edge.target) ?? []) {
          if (value === edge.boundValue) continue;
          liveOut.add(updates.get(value) ?? value);
        }
      }
      const next = new Set(local[index]!.usesBeforeDef);
      for (const value of liveOut) if (!local[index]!.defs.has(value)) next.add(value);
      if (!sameValueSet(next, liveIn.get(state.id)!)) {
        liveIn.set(state.id, next);
        changed = true;
      }
    }
  }
  return liveIn;
}
