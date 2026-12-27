// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566) The functions of a program that compute a number from what they get and do nothing else, except that they may
 * read elements of the arrays they get. Any thread may run them.
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { FMOD_EARLY_MAGNITUDE_FN, FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import { calledIntrinsic, suspendsFunction } from "../core/node-questions.js";
import { forEachInstrDeep, forEachNestedBuffer, type IrFunction, type IrInstr } from "../core/nodes.js";
import { effectsArePure, effectsOf } from "./effects.js";
import { leastFixpoint } from "./least-fixpoint.js";
import { reentryIn } from "./reentry.js";
import { isIrLoop } from "./slot-ssa.js";

/** Passes of a loop that the compiler knows nothing about. */
export const UNKNOWN_PASSES = 8;

/**
 * What code may consist of that several threads run at once. A list of what is allowed: a new instruction kind stays out
 * until somebody has looked at it. Nothing here allocates, throws or writes anything but variables.
 */
const COMPUTING: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>([
  "const",
  "binary",
  "unary",
  "select",
  "slot.read",
  "slot.write",
  "vec.len",
  "vec.get",
  "if",
  "if.stmt",
  "for.loop",
  "while.loop",
  "labeled.block",
  "br.label",
]);

const BUFFER_ACCESSES: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>(["buffer.get", "buffer.set"]);

/** What the backend brings along for `%`. */
const COMPUTING_HELPERS: ReadonlySet<string | undefined> = new Set([FMOD_FN, FMOD_EARLY_MAGNITUDE_FN]);

/** Whether `instr` alone, without the instructions in it and those of a function of the program, only computes. */
export function onlyComputes(instr: IrInstr): boolean {
  if (instr.kind === "vec.get") return instr.inBounds === true;
  if (instr.kind === "call") return COMPUTING_HELPERS.has(calledIntrinsic(instr));
  if (instr.kind !== "intrinsic") return COMPUTING.has(instr.kind);
  const effects = effectsOf(instr);
  return effectsArePure(effects) && !effects.creates;
}

/** Constants and slots are registers in the end. */
const FREE: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>(["const", "slot.read", "slot.write"]);

/** The function of the program that `instr` calls. */
export const calledBy = (instr: IrInstr): IrUnitId | undefined =>
  instr.kind === "call" && instr.target.binding.kind === "unit" ? instr.target.binding.unitId : undefined;

/** The answers of {@link numberFunctionsOf}. */
export type NumberFunctions = (unitId: IrUnitId) => number | undefined;

/** Whether `instr` may be in a pass of a loop that several threads run. For stores and jumps, their aim decides that. */
export function mayBeInPass(instr: IrInstr, costOfCall: NumberFunctions): boolean {
  const callee = calledBy(instr);
  if (callee !== undefined) return costOfCall(callee) !== undefined;
  return instr.kind === "vec.set" || BUFFER_ACCESSES.has(instr.kind) || onlyComputes(instr);
}

/** About how many simple instructions `instr` takes, without those in it. It calls only what computes a number. */
export function costOf(instr: IrInstr, costOfCall: NumberFunctions): number {
  const callee = calledBy(instr);
  return callee === undefined ? Number(!FREE.has(instr.kind)) : costOfCall(callee)!;
}

/** Answers for a function of `functions` about how many simple instructions a call runs, if all it does is compute. */
export function numberFunctionsOf(functions: readonly IrFunction[]): NumberFunctions {
  const program = new Map(functions.map((fn) => [fn.unitId, fn]));
  const reentryOf = reentryIn(functions);
  /** A function that calls itself could need more stack than a helping thread has. */
  const doesMore = leastFixpoint((unitId: IrUnitId): boolean => {
    const fn = program.get(unitId)!;
    if (suspendsFunction(fn)) return true;
    const leadsBack = reentryOf(fn);
    return fn.blocks.some(({ instrs }) =>
      instrs.some((instr) => {
        let more = leadsBack(instr);
        forEachInstrDeep(instr, (nested) => {
          const callee = calledBy(nested);
          more ||= callee === undefined ? nested.kind !== "early.return" && !onlyComputes(nested) : doesMore(callee);
        });
        return more;
      }),
    );
  });
  const costs = new Map<IrUnitId, number>();
  const costOfCall = (unitId: IrUnitId): number => {
    let cost = costs.get(unitId);
    if (cost === undefined) {
      cost = program.get(unitId)!.blocks.reduce((sum, { instrs }) => sum + costOfAll(instrs), 1);
      costs.set(unitId, cost);
    }
    return cost;
  };
  const costOfAll = (buffer: readonly IrInstr[]): number => {
    let cost = 0;
    for (const instr of buffer) {
      const passes = isIrLoop(instr) ? UNKNOWN_PASSES : 1;
      cost += costOf(instr, costOfCall);
      forEachNestedBuffer(instr, (nested) => (cost += passes * costOfAll(nested)));
    }
    return cost;
  };
  return (unitId) => (doesMore(unitId) ? undefined : costOfCall(unitId));
}
