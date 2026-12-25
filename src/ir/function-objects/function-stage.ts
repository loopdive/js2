// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9188) The part of the compiler that looks at one function at a time answers from a store: the same function gets the
// same answer in every program. What looks at the whole program (inlining, value ranges, unused functions) is no stage
// and runs as ever, between the stages, so a program is optimized the same with a store and without one.

import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import type { IrFunction } from "../core/nodes.js";
import type { GvnCounters } from "../passes/gvn-core.js";
import { FunctionSymbols, relocatableText, relocated } from "./relocatable-function.js";

/** Texts by texts. A store may forget; it may not answer with what was written for another question. */
export interface FunctionStore {
  read(question: string): string | undefined;
  write(question: string, answer: string): void;
}

let store: FunctionStore | undefined;

/** One store for all compiles of this process. It changes how long they take, not what they answer. */
export function useFunctionStore(next: FunctionStore | undefined): void {
  store = next;
}

/** What the stages of one program change beside its functions. */
export interface StageState {
  readonly allocations: AllocSiteRegistry;
  readonly counters: GvnCounters;
  /** The functions no pass changes any more. */
  readonly finished: Set<IrFunction>;
}

interface StageAnswer {
  /** Absent where the stage changes nothing. */
  readonly fn?: string;
  readonly finished: boolean;
  readonly counted: Readonly<Record<(typeof COUNTERS)[number], number>>;
  /** The sites that are gone, each with the one that took its place, if any. */
  readonly gone: readonly (readonly [site: number, into?: number])[];
}

const COUNTERS = ["functions", "merged", "poisoned"] as const;

/**
 * `variant` names the stage and everything but the function that its result depends on. The result may not depend on
 * what the function's text only numbers: which identities, names and source places it holds, beyond which of them are
 * equal. A note a pass leaves on a surviving allocation site is not part of the answer: the string encodings are
 * analyzed again after the last stage.
 */
export function functionStage(
  variant: string,
  state: StageState,
  run: (fn: IrFunction) => IrFunction,
): (fn: IrFunction) => IrFunction {
  const objects = store;
  if (!objects) return run;
  return (fn) => {
    const symbols = new FunctionSymbols();
    const text = relocatableText(fn, symbols);
    symbols.close();
    if (text === undefined || !symbols.sites.values.every((site) => state.allocations.resolve(site)?.id === site))
      return run(fn);
    const question = `${variant} ${state.finished.has(fn)}\n${text}`;
    const stored = objects.read(question);
    const known = answerIn(stored);
    if (known && !preparedValidationEnabled()) return replay(known, fn, symbols, state);
    const before = { ...state.counters };
    const result = run(fn);
    const answer = answerOf(fn, result, before, symbols, state);
    if (known && stored !== answer) throw new Error(`function store: ${variant} has another result for ${fn.name}`);
    if (answer !== undefined) objects.write(question, answer);
    return result;
  };
}

/** A damaged file, after a power cut for example, is no answer: the function is made again and written over it. */
function answerIn(stored: string | undefined): StageAnswer | undefined {
  try {
    return stored === undefined ? undefined : JSON.parse(stored);
  } catch {
    return undefined;
  }
}

function answerOf(
  fn: IrFunction,
  result: IrFunction,
  before: GvnCounters,
  symbols: FunctionSymbols,
  { allocations, counters, finished }: StageState,
): string | undefined {
  const text = result === fn ? undefined : relocatableText(result, symbols);
  if (result !== fn && text === undefined) return undefined;
  const { sites } = symbols;
  const answer: StageAnswer = {
    ...(text === undefined ? {} : { fn: text }),
    finished: finished.has(result),
    counted: {
      functions: counters.functions - before.functions,
      merged: counters.merged - before.merged,
      poisoned: counters.poisoned - before.poisoned,
    },
    gone: sites.values.flatMap((site, number): StageAnswer["gone"] => {
      const now = allocations.resolve(site);
      if (now?.id === site) return [];
      return [now ? [number, sites.numberOf(now.id)] : [number]];
    }),
  };
  return JSON.stringify(answer);
}

function replay(answer: StageAnswer, fn: IrFunction, symbols: FunctionSymbols, state: StageState): IrFunction {
  const { allocations, counters, finished } = state;
  const siteOf = (number: number) => symbols.sites.values[number]!;
  for (const [site, into] of answer.gone) {
    if (into === undefined) allocations.retire(siteOf(site));
    else allocations.alias(siteOf(site), siteOf(into));
  }
  for (const name of COUNTERS) counters[name] += answer.counted[name];
  const result = answer.fn === undefined ? fn : relocated(answer.fn, symbols);
  if (answer.finished) finished.add(result);
  return result;
}
