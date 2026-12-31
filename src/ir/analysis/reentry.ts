// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a function can start again while it runs (#9055): from a call that leads back to it, or from code out of sight. */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { strongComponents } from "../../shared/contracts/strong-components.js";
import { forEachBodyInstruction, suspendsFunction } from "../core/node-questions.js";
import { forEachInstrDeep, type IrFunction, type IrInstr } from "../core/nodes.js";
import { rowOf, runsCode } from "../core/instruction-fields.js";
import { rememberedByFunction } from "./function-answers.js";
import { closedOperation } from "./runtime-operations.js";
import { leastFixpoint } from "./least-fixpoint.js";

/** The functions that instructions call, or that they can run code which they do not name. */
type Calls = ReadonlySet<IrUnitId> | "unknown";
type CallGraph = ReadonlyMap<IrUnitId, Calls>;

/** `functions` are all of the program. The answer tells for one of them whether an instruction of it can start it again. */
export const reentryIn = (functions: readonly IrFunction[]) => reentryAmong(callsOfProgram(functions));

/** Keep only the edges, since passes replace the functions before asking about calls. */
export function callsOfProgram(functions: readonly IrFunction[]): CallGraph {
  const calls = new Map<IrUnitId, Calls>();
  for (const fn of functions) calls.set(fn.unitId, callsOf(fn));
  return calls;
}

// The edges of an unchanged body stay the same. Their targets can change, so the components belong to the program.
const callsOf = rememberedByFunction<Calls>((fn) => {
  if (suspendsFunction(fn)) return "unknown";
  const targets = new Set<IrUnitId>();
  const direct = (id: IrUnitId) => {
    targets.add(id);
    return false;
  };
  let unknown = false;
  forEachBodyInstruction(fn, (instr) => {
    unknown ||= mayCall(instr, direct);
  });
  return unknown ? "unknown" : targets;
});

/** A known call can lead back exactly within a cycle. Mark components that can reach unknown code as well. */
function components(calls: CallGraph) {
  const order = new Map<IrUnitId, number>();
  const edges = (id: IrUnitId) => {
    const targets = calls.get(id);
    return targets === "unknown" || !targets ? [] : targets;
  };
  for (const group of strongComponents(calls.keys(), edges)) {
    const unknown = group.some((id) => {
      const targets = calls.get(id);
      if (!targets || targets === "unknown") return true;
      for (const target of targets) if (order.get(target) === -1) return true;
      return false;
    });
    const rank = unknown ? -1 : order.size;
    for (const id of group) order.set(id, rank);
  }
  return order;
}

export function reentryAmong(calls: CallGraph): (fn: IrFunction) => (instr: IrInstr) => boolean {
  let order: Map<IrUnitId, number> | undefined;
  return ({ unitId: own }) => {
    let reaches: ((id: IrUnitId) => boolean) | undefined;
    const startsAgain = (target: IrUnitId): boolean => {
      order ??= components(calls);
      const callee = order.get(target) ?? -1;
      const caller = order.get(own) ?? -1;
      if (callee === -1 || callee === caller) return true;
      if (caller === -1 || callee < caller) return false;
      // Only a new call introduced since the graph was made can go against the component order.
      reaches ??= leastFixpoint((id: IrUnitId) => {
        if (id === own) return true;
        const next = calls.get(id);
        if (!next || next === "unknown") return true;
        for (const edge of next) if (reaches!(edge)) return true;
        return false;
      });
      return reaches(target);
    };
    return (instr) => {
      let found = false;
      forEachInstrDeep(instr, (nested) => (found ||= mayCall(nested, startsAgain)));
      return found;
    };
  };
}

/** The same unknown writes as in ownEffectsOf, without building sets of slots and memory for each instruction. */
function mayCall(instr: IrInstr, direct: (id: IrUnitId) => boolean): boolean {
  if (instr.kind === "call") {
    const { binding } = instr.target;
    if (binding.kind === "unit") return direct(binding.unitId);
    if (instr.effects) return instr.effects.runsClosures;
    const operation = closedOperation(instr);
    if (operation) return operation.writes === "any";
  }
  const row = rowOf(instr.kind);
  return row.writes === "any" || runsCode(instr, row);
}
