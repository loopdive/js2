// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where only code runs that is in sight (#9055): the instructions themselves, and functions of the program that they call
 * directly, which end without calling themselves. A function whose own instructions do no more than that cannot start
 * again before they are through.
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { bufferFields } from "../core/instruction-fields.js";
import { suspendsFunction } from "../core/node-questions.js";
import { forEachInstrDeep, type IrFunction, type IrInstr } from "../core/nodes.js";
import { effectsOf } from "./effects.js";
import { leastFixpoint } from "./least-fixpoint.js";

/** `functions` are all of the program. The answer tells whether everything that an instruction runs is in sight. */
export function codeInSight(functions: readonly IrFunction[]): (instr: IrInstr) => boolean {
  const program = new Map(functions.map((fn) => [fn.unitId, fn]));
  const callees = new Map<IrUnitId, ReadonlySet<IrUnitId> | undefined>();
  const calleesOf = (unitId: IrUnitId): ReadonlySet<IrUnitId> | undefined => {
    if (!callees.has(unitId)) {
      const fn = program.get(unitId);
      callees.set(
        unitId,
        fn && !suspendsFunction(fn) ? calledBy(fn.blocks.flatMap(({ instrs }) => instrs)) : undefined,
      );
    }
    return callees.get(unitId);
  };
  const allEnd = (called: ReadonlySet<IrUnitId> | undefined): boolean =>
    called !== undefined && [...called].map(endsInSight).every((ends) => ends);
  const endsInSight = leastFixpoint((unitId: IrUnitId): boolean => allEnd(calleesOf(unitId)));
  return (instr) => allEnd(calledBy([instr]));
}

/** The functions that `instrs` call, or `undefined` if they can run something else. */
function calledBy(instrs: readonly IrInstr[]): ReadonlySet<IrUnitId> | undefined {
  const called = new Set<IrUnitId>();
  let runsUnseen = false;
  const visit = (instr: IrInstr): void => {
    if (instr.kind === "call" && instr.target.binding.kind === "unit") called.add(instr.target.binding.unitId);
    else runsUnseen ||= canRunCode(instr);
  };
  for (const instr of instrs) forEachInstrDeep(instr, visit);
  return runsUnseen ? undefined : called;
}

/** The instruction itself, not what is nested in it, can start code that it does not name. */
function canRunCode(instr: IrInstr): boolean {
  if (bufferFields(instr.kind).length > 0) return instr.kind === "forof.iter";
  const { readsHeap, writesHeap, control } = effectsOf(instr);
  return readsHeap && writesHeap && !control;
}
