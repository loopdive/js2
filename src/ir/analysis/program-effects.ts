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
import type { IrFunction, IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import { strongComponents } from "../../shared/contracts/strong-components.js";
import { ownEffectsOf } from "./effects.js";
import { joinMemory, NO_MEMORY, type IrMemory } from "./memory-kinds.js";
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

const join = (a: Sum, b: Sum): Sum => ({
  reads: joinMemory(a.reads, b.reads),
  writes: joinMemory(a.writes, b.writes),
  throws: a.throws || b.throws,
  creates: a.creates || b.creates,
  runsClosures: a.runsClosures || b.runsClosures,
});

/** What an instruction does itself, and what it runs on top. */
interface Deed {
  readonly own: Sum;
  readonly runs: readonly Runnable[];
}

/** `functions` are all of the program. The answers are for its calls: nothing for one that may do anything. */
export function callEffectsIn(functions: readonly IrFunction[], program: ProgramCode) {
  const { units, unitOf } = indexCallUnits(functions);
  const texts = new Map<IrFunction, ReadonlyMap<IrValueId, string>>();
  /** The key of a property, where it is written out. */
  const keyOf = (fn: IrFunction, { args }: IrInstrCall): string | undefined => {
    let known = texts.get(fn);
    if (!known) texts.set(fn, (known = stringsIn(fn)));
    return known.get(args[1]!);
  };
  const runsClosure = (fn: IrFunction, call: IrInstrCall, { runs }: RuntimeOperation): boolean => {
    const usesAccessors = runs === "accessors" || runs === "accessors or length conversion";
    if (runs === "closures" || (usesAccessors && program.hasAccessors)) return true;
    const converts = runs === "length conversion" || runs === "accessors or length conversion";
    return converts && (keyOf(fn, call) ?? "length") === "length";
  };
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
    const own = suspendsFunction(fn) || loopsByJumps(fn) ? ANYTHING : { ...NOTHING, throws: stops(fn) };
    const part = { own, runs: new Set<Runnable>() };
    forEachBodyInstruction(fn, (instr) => {
      if (instr.kind === "closure.new") {
        const { binding } = instr.liftedFunc;
        const target = binding.kind === "unit" ? units.get(binding.unitId) : undefined;
        if (target) closures.add(target);
        else closuresOwn = ANYTHING;
      }
      const { own, runs } = deedOf(fn, instr);
      part.own = join(part.own, own);
      for (const run of runs) part.runs.add(run);
    });
    parts.set(fn, part);
  }
  parts.set(CLOSURES, { own: { ...closuresOwn, runsClosures: true }, runs: closures });

  const sums = new Map<Runnable, Sum>();
  for (const group of strongComponents(parts.keys(), (node) => parts.get(node)!.runs)) {
    const members = group.map((node) => parts.get(node)!);
    const isCycle = members.some(({ runs }) => group.some((node) => runs.has(node)));
    let sum: Sum = { ...NOTHING, throws: isCycle };
    for (const { own, runs } of members) {
      sum = join(sum, own);
      for (const run of runs) sum = join(sum, sums.get(run) ?? NOTHING);
    }
    for (const node of group) sums.set(node, sum);
  }

  const shared = new Map<string, IrCallEffects>();
  return (fn: IrFunction, call: IrInstrCall): IrCallEffects | undefined => {
    const { own, runs } = deedOf(fn, call);
    const { reads, writes, ...others } = runs.reduce((sum, run) => join(sum, sums.get(run)!), own);
    if (reads === "any" || writes === "any") return undefined;
    const effects: IrCallEffects = { reads: inOrder(reads), writes: inOrder(writes), ...others };
    const key = JSON.stringify(effects);
    if (!shared.has(key)) shared.set(key, Object.freeze(effects));
    return shared.get(key);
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

function stringsIn(fn: IrFunction): ReadonlyMap<IrValueId, string> {
  const strings = new Map<IrValueId, string>();
  forEachBodyInstruction(fn, (instr) => {
    if (instr.result === null) return;
    // A key is handed over as a value of any type.
    const text = instr.kind === "coerce.to_externref" ? strings.get(instr.value) : undefined;
    if (instr.kind === "string.const") strings.set(instr.result, instr.value);
    else if (text !== undefined) strings.set(instr.result, text);
  });
  return strings;
}

const inOrder = (memory: ReadonlySet<IrMemoryKind>): readonly IrMemoryKind[] => Object.freeze([...memory].sort());
