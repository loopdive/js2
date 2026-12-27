// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a function can start again while it runs (#9055): from a call that leads back to it, or from code out of sight. */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { suspendsFunction } from "../core/node-questions.js";
import { forEachInstrDeep, type IrFunction, type IrInstr } from "../core/nodes.js";
import { ownEffectsOf } from "./effects.js";
import { leastFixpoint } from "./least-fixpoint.js";

/** `functions` are all of the program. The answer tells for one of them whether an instruction of it can start it again. */
export function reentryIn(functions: readonly IrFunction[]): (fn: IrFunction) => (instr: IrInstr) => boolean {
  const program = new Map(functions.map((fn) => [fn.unitId, fn]));
  const known = new Map<IrUnitId, Calls>();
  const callsOf = (unitId: IrUnitId): Calls => {
    let calls = known.get(unitId);
    if (calls === undefined) {
      const fn = program.get(unitId)!;
      // The result of an async function is a promise, which looks for a `then` in the value it gets.
      calls = suspendsFunction(fn) ? "unknown" : callsIn(fn.blocks.flatMap(({ instrs }) => instrs));
      known.set(unitId, calls);
    }
    return calls;
  };
  return ({ unitId: own }) => {
    const leadsBack = (calls: Calls): boolean => calls === "unknown" || [...calls].some(startsAgain);
    const startsAgain = leastFixpoint((unitId: IrUnitId): boolean => unitId === own || leadsBack(callsOf(unitId)));
    return (instr) => leadsBack(callsIn([instr]));
  };
}

/** The functions that instructions call, or that they can run code which they do not name. */
type Calls = ReadonlySet<IrUnitId> | "unknown";

function callsIn(instrs: readonly IrInstr[]): Calls {
  const called = new Set<IrUnitId>();
  let areKnown = true;
  for (const instr of instrs) {
    forEachInstrDeep(instr, (nested) => {
      if (nested.kind === "call" && nested.target.binding.kind === "unit") called.add(nested.target.binding.unitId);
      else areKnown &&= !runsUnnamedCode(nested);
    });
  }
  return areKnown ? called : "unknown";
}

/** Code that nothing is known of may write any memory. */
const runsUnnamedCode = (instr: IrInstr): boolean =>
  ownEffectsOf(instr).writes === "any" || (instr.kind === "call" && instr.effects?.runsClosures === true);
