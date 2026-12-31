// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9585) Puts the answer in the place of what only the whole program can tell to be constant: a call with constant
 * operands of a function that only computes, and a read of a top-level `const` of a number.
 */
import { arePairedIrModuleGlobalBindingIds } from "../abi-bindings.js";
import { FunctionEvaluator } from "../analysis/evaluate-function.js";
import { rememberedByFunction } from "../analysis/function-answers.js";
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
import type { Rebuild } from "../function-objects/previous-functions.js";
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
  reuse?: { finished: WeakSet<IrFunction>; rebuild?: Rebuild },
): readonly IrFunction[] {
  let current = functions;
  let globals: ReadonlyMap<string, IrConst> = new Map();
  let targetOf: ReturnType<typeof directTargets> | undefined;
  const globalValue = (instr: IrInstr): IrConst | undefined =>
    instr.kind === "global.get" ? globals.get(instr.target.binding.bindingId) : undefined;
  const calleeOf = (call: IrInstrCall) => {
    const target = (targetOf ??= directTargets(current))(call);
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
    const run = (fn: IrFunction) => fold(fn, answers);
    const fromGlobals =
      current === functions && globals.size && reuse?.rebuild
        ? reuse.rebuild.stage("global reads", run, (fn) => functionContents(fn).ofKind("global.get").map(globalValue))
        : run;
    const folded = mapArray(current, (fn) => {
      if (!reuse || mayEvaluateCall(fn)) return run(fn);
      if (globals.size && functionContents(fn).ofKind("global.get").some(globalValue)) return fromGlobals(fn);
      // A clean body needs a new round only if the program can supply a constant.
      return reuse.finished.has(fn) ? fn : run(fn);
    });
    // A cleaned function can learn only from a global read or an evaluable call.
    // Once the last such use is gone there is no second census, even for a
    // program with many remaining stores. A parameter cannot be a number pair.
    if (
      reuse &&
      folded.every(
        (fn) => reuse.finished.has(fn) && !functionContents(fn).ofKind("global.get").length && !mayEvaluateCall(fn),
      )
    )
      return folded;
    // Give single answers first use of the budget. A choice needs the same proof for each of its two paths.
    if (folded === current || (current !== functions && globals.size === known))
      return mapArray(folded, (fn) => foldCallPairs(fn, calleeOf, evaluator));
    current = folded;
    targetOf = undefined;
  }
}

/** Only a direct call with a result can spend the shared evaluator budget. Parameters are
 * never SSA constants in this pass. A potentially evaluable call always runs against today's graph. */
function mayEvaluateCall(fn: IrFunction): boolean {
  let parameters: Set<IrValueId> | undefined;
  for (const call of functionContents(fn).ofKind("call")) {
    if (call.result === null || call.target.binding.kind !== "unit") continue;
    if (fn.params.length === 0 || call.args.length === 0) return true;
    if (fn.params.length === 1) {
      if (!call.args.includes(fn.params[0]!.value)) return true;
    } else {
      parameters ??= new Set(fn.params.map((param) => param.value));
      if (!call.args.some((arg) => parameters!.has(arg))) return true;
    }
  }
  return false;
}

/**
 * The globals that only one instruction ever writes, with a constant, as the initialization of a `let` or `const`. A
 * read in front of that one throws, so no code sees another value.
 */
function constantGlobals(
  functions: readonly IrFunction[],
  exported: ReadonlySet<string>,
): ReadonlyMap<string, IrConst> {
  const written = new Set<string>();
  const constants = new Map<string, IrConst>();
  for (const fn of functions) {
    const contents = functionContents(fn);
    if (!contents.ofKind("global.set").length) continue;
    for (const { id, initial } of assignmentsOf(fn)) {
      if (written.has(id)) constants.delete(id);
      else {
        written.add(id);
        if (initial && !exported.has(id)) constants.set(id, initial);
      }
    }
  }
  return constants;
}

interface Assignment {
  readonly id: string;
  initial?: IrConst;
}

// (#9375) Only the stores and the adjacent TDZ pairs belong to a body. Count all writers again
// in each round, including those in another module.
const assignmentsOf = rememberedByFunction((fn): readonly Assignment[] => {
  const rows: Assignment[] = [];
  const values = new Map<IrValueId, IrConst>();
  let previous: IrInstrGlobalSet | undefined;
  // The states of a suspended function write as well, and are not in its columns.
  forEachBodyInstruction(fn, (instr) => {
    if (instr.kind === "const" && HELD_AS_NUMBERS.has(instr.value.kind)) values.set(instr.result!, instr.value);
    if (instr.kind !== "global.set") return;
    if (previous) {
      const value = values.get(previous.value);
      if (value && isInitialization(previous, instr)) rows[rows.length - 1]!.initial = value;
    }
    rows.push({ id: instr.target.binding.bindingId });
    previous = instr;
  });
  return rows;
});

const HELD_AS_NUMBERS: ReadonlySet<IrConst["kind"]> = new Set(["f64", "i32", "bool"]);

/** The initialization of a `let` or `const` sets the flag for reads in front of it next. */
const isInitialization = (value: IrInstrGlobalSet, flag: IrInstrGlobalSet): boolean =>
  arePairedIrModuleGlobalBindingIds(value.target.binding.bindingId, flag.target.binding.bindingId);
