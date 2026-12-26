// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9585) Puts the answer in the place of what only the whole program can tell to be constant: a call with constant
 * operands of a function that only computes, and a read of a top-level `const` of a number.
 */
import { arePairedIrModuleGlobalBindingIds } from "../abi-bindings.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { FunctionEvaluator } from "../analysis/evaluate-function.js";
import { directTargets } from "../analysis/prepared-call-effects.js";
import {
  mapArray,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrInstrGlobalSet,
  type IrValueId,
} from "../core/nodes.js";
import { forEachBodyInstruction, suspendsFunction } from "../core/node-questions.js";
import { constantFold, type ProgramAnswers } from "./constant-fold.js";

/**
 * `functions` with these constants, each changed one as `cleanUp` leaves it. The host can store in the `exported` globals as
 * well.
 */
export function foldProgramConstants(
  functions: readonly IrFunction[],
  exported: ReadonlySet<string>,
  registry: AllocSiteRegistry,
  cleanUp: (fn: IrFunction) => IrFunction,
): readonly IrFunction[] {
  let current = functions;
  let globals: ReadonlyMap<string, IrConst> = new Map();
  let targetOf = directTargets(current);
  const globalValue = (instr: IrInstr): IrConst | undefined =>
    instr.kind === "global.get" ? globals.get(instr.target.binding.bindingId) : undefined;
  // One for all rounds, as it limits what the whole program may take.
  const evaluator = new FunctionEvaluator((call) => {
    const target = targetOf(call);
    return target && !suspendsFunction(target) ? target : undefined;
  }, globalValue);
  const answers: ProgramAnswers = (instr, constantOf) => {
    if (instr.kind !== "call") return globalValue(instr);
    if (instr.result === null) return undefined;
    const operands = instr.args.flatMap((arg) => constantOf(arg) ?? []);
    return operands.length === instr.args.length ? evaluator.answerOf(instr, operands) : undefined;
  };
  // A constant can make another one: `const WEEK = 7 * DAY`.
  for (;;) {
    const known = globals.size;
    globals = constantGlobals(current, exported);
    const folded = mapArray(current, (fn) => {
      const next = constantFold(fn, registry, "take-arm", answers);
      return next === fn ? fn : cleanUp(next);
    });
    if (folded === current || (current !== functions && globals.size === known)) return folded;
    current = folded;
    targetOf = directTargets(current);
  }
}

/**
 * The globals that only one instruction ever writes, with a constant, as the initialization of a `let` or `const`. A
 * read in front of that one throws, so no code sees another value.
 */
function constantGlobals(
  functions: readonly IrFunction[],
  exported: ReadonlySet<string>,
): ReadonlyMap<string, IrConst> {
  const writes = new Map<string, number>();
  const constants = new Map<string, IrConst>();
  for (const fn of functions) {
    const values = new Map<IrValueId, IrConst>();
    let previous: IrInstrGlobalSet | undefined;
    forEachBodyInstruction(fn, (instr) => {
      if (instr.kind === "const" && HELD_AS_NUMBERS.has(instr.value.kind)) values.set(instr.result!, instr.value);
      if (instr.kind !== "global.set") return;
      const { bindingId } = instr.target.binding;
      writes.set(bindingId, (writes.get(bindingId) ?? 0) + 1);
      const value = previous && values.get(previous.value);
      if (value && isInitialization(previous!, instr)) constants.set(previous!.target.binding.bindingId, value);
      previous = instr;
    });
  }
  return new Map([...constants].filter(([global]) => writes.get(global) === 1 && !exported.has(global)));
}

const HELD_AS_NUMBERS: ReadonlySet<IrConst["kind"]> = new Set(["f64", "i32", "bool"]);

/** The initialization of a `let` or `const` sets the flag for reads in front of it next. */
const isInitialization = (value: IrInstrGlobalSet, flag: IrInstrGlobalSet): boolean =>
  arePairedIrModuleGlobalBindingIds(value.target.binding.bindingId, flag.target.binding.bindingId);
