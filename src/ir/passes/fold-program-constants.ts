// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9585) Puts the answer in the place of what only the whole program can tell to be constant: a call with constant
 * operands of a function that only computes, and a read of a top-level `const` of a number.
 */
import { arePairedIrModuleGlobalBindingIds } from "../abi-bindings.js";
import { FunctionEvaluator } from "../analysis/evaluate-function.js";
import { functionContents } from "../analysis/function-contents.js";
import { directTargets } from "../analysis/prepared-call-effects.js";
import {
  mapArray,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrInstrGlobalSet,
  type IrValueId,
} from "../core/nodes.js";
import { forEachBodyInstruction, suspendsFunction } from "../core/node-questions.js";
import type { ProgramAnswers } from "./constant-fold.js";
import { foldCallPairs } from "./fold-call-pairs.js";

/**
 * `functions` with these constants, each as `fold` leaves it with the answers it gets. The host can store in the `exported` globals as
 * well.
 */
export function foldProgramConstants(
  functions: readonly IrFunction[],
  exported: ReadonlySet<string>,
  fold: (fn: IrFunction, answers: ProgramAnswers) => IrFunction,
): readonly IrFunction[] {
  let current = functions;
  let globals: ReadonlyMap<string, IrConst> = new Map();
  let targetOf = directTargets(current);
  const globalValue = (instr: IrInstr): IrConst | undefined =>
    instr.kind === "global.get" ? globals.get(instr.target.binding.bindingId) : undefined;
  const calleeOf = (call: IrInstrCall) => {
    const target = targetOf(call);
    return target && !suspendsFunction(target) ? target : undefined;
  };
  // One budget for all functions and rounds.
  const evaluator = new FunctionEvaluator(calleeOf, globalValue);
  const answers: ProgramAnswers = (instr, constantOf) => {
    if (instr.kind !== "call") return globalValue(instr);
    if (instr.result === null || !calleeOf(instr)) return undefined;
    const operands: IrConst[] = [];
    for (const arg of instr.args) {
      const value = constantOf(arg);
      if (value === undefined) return undefined;
      operands.push(value);
    }
    return evaluator.answerOf(instr, operands);
  };
  // A constant can make another one: `const WEEK = 7 * DAY`.
  for (;;) {
    const known = globals.size;
    globals = constantGlobals(current, exported);
    const folded = mapArray(current, (fn) => fold(fn, answers));
    // Give single answers first use of the budget. A choice needs the same proof for each of its two paths.
    if (folded === current || (current !== functions && globals.size === known))
      return mapArray(folded, (fn) => foldCallPairs(fn, calleeOf, evaluator));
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
    if (functionContents(fn).ofKind("global.set").length === 0) continue;
    const values = new Map<IrValueId, IrConst>();
    let previous: IrInstrGlobalSet | undefined;
    // The states of a suspended function write as well, and are not in its columns.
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
