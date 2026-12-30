// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9857) What the calls of a whole program do: each function is summed up, and its callers get the sum.
 *
 *     const area = (s) => s.w * s.h;   →   a call of `area` reads properties, may throw, and changes nothing.
 *
 * A call that does not name its function, and a getter or a setter, may run any function that is a value somewhere:
 * those count as one, which does whatever any of them does. The functions of a cycle share one sum too. What a function
 * does to its slots and how it jumps ends with it, so no caller hears of that.
 */
import type { IrCallEffects, IrMemoryKind } from "../core/call-effects.js";
import { forEachBodyInstruction, isLoop, successorsOf, suspendsFunction } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrCall } from "../core/nodes.js";
import { strongComponents } from "../../shared/contracts/strong-components.js";
import { closureRunsOf } from "./closure-runs.js";
import { ownEffectsOf } from "./effects.js";
import { NO_MEMORY, type IrMemory } from "./memory-kinds.js";
import { indexCallUnits } from "./prepared-call-effects.js";
import { CALLS_CLOSURE, runtimeOperation, type RuntimeOperation } from "./runtime-operations.js";

export interface ProgramCode {
  /** Whether every function that can be called as a value is one of the program's own. */
  readonly hasAllClosures: boolean;
  /** Whether a property may have a getter or a setter that is a function of the program. */
  readonly hasAccessors: boolean;
}

/** Every function that is a value. */
const CLOSURES = "closures";
type Runnable = IrFunction | typeof CLOSURES;

interface Sum {
  readonly reads: IrMemory;
  readonly writes: IrMemory;
  readonly throws: boolean;
  readonly creates: boolean;
  readonly runsClosures: boolean;
}

const NOTHING: Sum = { reads: NO_MEMORY, writes: NO_MEMORY, throws: false, creates: false, runsClosures: false };
const ANYTHING: Sum = { reads: "any", writes: "any", throws: true, creates: true, runsClosures: true };

/** Each function and each component owns its two sets. Adding one new field must not copy all earlier fields. */
class Summary implements Sum {
  reads: Set<IrMemoryKind> | "any" = new Set();
  writes: Set<IrMemoryKind> | "any" = new Set();
  throws = false;
  creates = false;
  runsClosures = false;

  add(other: Sum): void {
    if (other.reads === "any") this.reads = "any";
    else if (this.reads !== "any") for (const kind of other.reads) this.reads.add(kind);
    if (other.writes === "any") this.writes = "any";
    else if (this.writes !== "any") for (const kind of other.writes) this.writes.add(kind);
    this.throws ||= other.throws;
    this.creates ||= other.creates;
    this.runsClosures ||= other.runsClosures;
  }
}

/** What an instruction does itself, and what it runs on top. */
interface Deed {
  readonly own: Sum;
  readonly runs: readonly Runnable[];
}

/** `functions` are all of the program. The answers are for its calls: nothing for one that may do anything. */
export function callEffectsIn(functions: readonly IrFunction[], program: ProgramCode) {
  const { units, unitOf } = indexCallUnits(functions);
  const runsClosure = closureRunsOf(program.hasAccessors);
  const deedOf = (fn: IrFunction, instr: IrInstr): Deed => {
    if (instr.kind === "call") {
      const target = unitOf(instr);
      // The shared caller of a method runs only if the method is not the expected one.
      if (target) return { own: NOTHING, runs: instr.sharedMethodArity === undefined ? [target] : [target, CLOSURES] };
      const operation = runtimeOperation(instr);
      if (operation) return operationDeed(operation, runsClosure(fn, instr, operation));
    }
    if (instr.kind === "closure.call") return operationDeed(CALLS_CLOSURE, true);
    return { own: ownSum(instr), runs: [] };
  };

  const parts = new Map<Runnable, { own: Sum; readonly runs: Set<Runnable> }>();
  const closures = new Set<Runnable>();
  let closuresOwn = program.hasAllClosures ? NOTHING : ANYTHING;
  for (const fn of functions) {
    const part = { own: new Summary(), runs: new Set<Runnable>() };
    if (suspendsFunction(fn) || loopsByJumps(fn)) part.own.add(ANYTHING);
    else part.own.throws = stops(fn);
    forEachBodyInstruction(fn, (instr) => {
      if (instr.kind === "closure.new") {
        const { binding } = instr.liftedFunc;
        const target = binding.kind === "unit" ? units.get(binding.unitId) : undefined;
        if (target) closures.add(target);
        else closuresOwn = ANYTHING;
      }
      const { own, runs } = deedOf(fn, instr);
      part.own.add(own);
      for (const run of runs) part.runs.add(run);
    });
    parts.set(fn, part);
  }
  parts.set(CLOSURES, { own: { ...closuresOwn, runsClosures: true }, runs: closures });

  const sums = new Map<Runnable, Sum>();
  for (const group of strongComponents(parts.keys(), (node) => parts.get(node)!.runs)) {
    const sum = new Summary();
    sum.throws = group.length > 1 || parts.get(group[0]!)!.runs.has(group[0]!);
    for (const node of group) {
      const { own, runs } = parts.get(node)!;
      sum.add(own);
      for (const run of runs) {
        const callee = sums.get(run);
        if (callee) sum.add(callee); // Other members of this cycle contribute their own effects above.
      }
    }
    for (const node of group) sums.set(node, sum);
  }

  const shared = new Map<string, IrCallEffects>();
  const direct = new Map<Sum, IrCallEffects | undefined>();
  const publish = ({ reads, writes, throws, creates, runsClosures }: Sum) => {
    if (reads === "any" || writes === "any") return undefined;
    const effects: IrCallEffects = { reads: inOrder(reads), writes: inOrder(writes), throws, creates, runsClosures };
    const key = JSON.stringify(effects);
    if (!shared.has(key)) shared.set(key, Object.freeze(effects));
    return shared.get(key);
  };
  return (fn: IrFunction, call: IrInstrCall): IrCallEffects | undefined => {
    const { own, runs } = deedOf(fn, call);
    // Every ordinary direct call to a member of the same component has the same answer.
    if (own === NOTHING && runs.length === 1) {
      const callee = sums.get(runs[0]!)!;
      if (!direct.has(callee)) direct.set(callee, publish(callee));
      return direct.get(callee);
    }
    if (runs.length === 0) return publish(own);
    const sum = new Summary();
    sum.add(own);
    for (const run of runs) sum.add(sums.get(run)!);
    return publish(sum);
  };
}

const operationDeed = ({ runs: _, ...own }: RuntimeOperation, runsClosures: boolean): Deed => ({
  own: { ...own, runsClosures },
  runs: runsClosures ? [CLOSURES] : [],
});

function ownSum(instr: IrInstr): Sum {
  // On the Prepared path the arguments of an instance without a constructor to call are its fields.
  if (instr.kind === "class.new" && !instr.target) return { ...NOTHING, creates: true };
  const { reads, writes, throws, creates } = ownEffectsOf(instr);
  if (writes === "any") return ANYTHING;
  return {
    reads,
    writes,
    // A loop may never end, and then nothing behind the call runs.
    throws: throws || instr.kind === "throw" || isLoop(instr),
    creates,
    runsClosures: false,
  };
}

/** Whether a block leads back to itself or to one before it. */
const loopsByJumps = ({ blocks }: IrFunction): boolean =>
  blocks.some(({ id, terminator }) => successorsOf(terminator).some(({ target }) => target <= id));

/** Whether a block ends the program, as the body does that stands for code that js2 cannot compile. */
const stops = ({ blocks }: IrFunction): boolean => blocks.some(({ terminator }) => terminator.kind === "unreachable");

const inOrder = (memory: ReadonlySet<IrMemoryKind>): readonly IrMemoryKind[] => Object.freeze([...memory].sort());
