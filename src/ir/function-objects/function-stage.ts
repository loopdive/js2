// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9188) The part of the compiler that looks at one function at a time answers from a store: the same function gets the
// same answer in every program. What looks at the whole program (inlining, value ranges, unused functions) is no stage
// and runs as ever, between the stages, so a program is optimized the same with a store and without one.

import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import type { AllocSiteId, IrFunction } from "../core/nodes.js";
import type { GvnCounters } from "../passes/gvn-core.js";
import { asInLastBuild, forgetLastBuild, isSame } from "../analysis/previous-build.js";
import { FunctionSymbols, relocatableBytes, relocated } from "./relocatable-function.js";

/** Bytes by bytes. A store may forget; it may not answer with what was written for another question. */
export interface FunctionStore {
  read(question: Uint8Array): Uint8Array | undefined;
  write(question: Uint8Array, answer: Uint8Array): void;
}

let store: FunctionStore | undefined;
let keepsLastBuild = false;

/** One store for all compiles of this process. It changes how long they take, not what they answer. */
export function useFunctionStore(next: FunctionStore | undefined): void {
  if (next !== store) forgetLastBuild();
  store = next;
  keepsLastBuild = next !== undefined;
}

/** (#9663) For a process that builds a program again and again: the last build is its store, in memory. */
export function keepLastBuild(): void {
  keepsLastBuild = true;
}

/** What the stages of one program change beside its functions. */
export interface StageState {
  readonly allocations: AllocSiteRegistry;
  readonly counters: GvnCounters;
  /** The functions no pass changes any more. */
  readonly finished: Set<IrFunction>;
}

/** `functions` as the last build of this process had them at this `place` of the pipeline, where it had the same. */
export function keptFunctions(
  place: string,
  functions: readonly IrFunction[],
  { finished }: StageState,
): readonly IrFunction[] {
  if (!keepsLastBuild) return functions;
  const kept = asInLastBuild(place, functions);
  kept.forEach((fn, at) => finished.has(functions[at]!) && finished.add(fn));
  return kept;
}

interface StageAnswer {
  /** Absent where the stage changes nothing. */
  readonly fn?: IrFunction;
  readonly finished: boolean;
  readonly counted: Readonly<Record<(typeof COUNTERS)[number], number>>;
  /** The sites that are gone, each with the one that took its place, if any. */
  readonly gone: readonly (readonly [site: number, into?: number])[];
}

/** An answer to a function of this process, and the allocation sites that its numbers stand for. */
interface LiveAnswer {
  readonly answer: StageAnswer;
  readonly sites: readonly AllocSiteId[];
}

/** By the function and the question. A build that has the function of the last one needs no bytes. */
const liveAnswers = new WeakMap<IrFunction, Map<string, LiveAnswer>>();

const COUNTERS = ["functions", "merged", "poisoned"] as const;

/**
 * `variant` names the stage and everything but the function that its result depends on. The result may not depend on
 * what the function's bytes only number: which identities, names, source places and error messages it holds, beyond
 * which of them are equal. A note a pass leaves on a surviving allocation site is not part of the answer: the string
 * encodings are analyzed again after the last stage.
 */
export function functionStage(
  variant: string,
  state: StageState,
  run: (fn: IrFunction) => IrFunction,
  /** Takes no longer than writing and reading bytes, so only the last build of this process is asked. */
  isShort = false,
): (fn: IrFunction) => IrFunction {
  if (!keepsLastBuild) return run;
  const objects = isShort ? undefined : store;
  const hasOwnSites = (sites: readonly AllocSiteId[]) =>
    sites.every((site) => state.allocations.resolve(site)?.id === site);
  return (fn) => {
    const asked = `${variant} ${state.finished.has(fn)}`;
    const live = liveAnswers.get(fn)?.get(asked);
    if (live && hasOwnSites(live.sites) && !preparedValidationEnabled()) return replay(live, fn, state);
    const keep = (answer: StageAnswer, sites: readonly AllocSiteId[]): void => {
      if (live && !isSame(live.answer, answer))
        throw new Error(`last build: ${variant} has another result for ${fn.name}`);
      const answers = liveAnswers.get(fn) ?? new Map<string, LiveAnswer>();
      liveAnswers.set(fn, answers.set(asked, { answer, sites }));
    };
    if (!objects) {
      const sites = allocationsIn(fn);
      if (!hasOwnSites(sites)) return run(fn);
      const before = { ...state.counters };
      const result = run(fn);
      // A new site has another number in each build.
      if (allocationsIn(result).every((site) => sites.includes(site)))
        keep(answerOf(fn, result, before, sites, state), sites);
      return result;
    }
    const symbols = new FunctionSymbols();
    const question = relocatableBytes([variant, state.finished.has(fn), fn], fn, symbols);
    symbols.close();
    const sites = symbols.sites.values;
    if (question === undefined || !hasOwnSites(sites)) return run(fn);
    const stored = objects.read(question);
    // A damaged file, after a power cut for example, is no answer: the function is made again and written over it.
    const known = stored && (relocated(stored, symbols) as StageAnswer | undefined);
    if (known && !preparedValidationEnabled()) {
      keep(known, sites);
      return replay({ answer: known, sites }, fn, state);
    }
    const before = { ...state.counters };
    const result = run(fn);
    const answer = answerOf(fn, result, before, sites, state);
    const bytes = relocatableBytes(answer, result, symbols);
    if (known && !sameBytes(stored, bytes))
      throw new Error(`function store: ${variant} has another result for ${fn.name}`);
    if (bytes !== undefined) {
      keep(answer, sites);
      objects.write(question, bytes);
    }
    return result;
  };
}

function allocationsIn(fn: IrFunction): readonly AllocSiteId[] {
  const sites = new Set<AllocSiteId>();
  forEachBodyInstruction(fn, ({ alloc }) => alloc !== undefined && sites.add(alloc));
  return [...sites];
}

function sameBytes(one: Uint8Array, other: Uint8Array | undefined): boolean {
  return one.length === other?.length && one.every((byte, at) => byte === other[at]);
}

function answerOf(
  fn: IrFunction,
  result: IrFunction,
  before: GvnCounters,
  sites: readonly AllocSiteId[],
  { allocations, counters, finished }: StageState,
): StageAnswer {
  const numbers = new Map(sites.map((site, number) => [site, number]));
  return {
    ...(result === fn ? {} : { fn: result }),
    finished: finished.has(result),
    counted: {
      functions: counters.functions - before.functions,
      merged: counters.merged - before.merged,
      poisoned: counters.poisoned - before.poisoned,
    },
    gone: sites.flatMap((site, number): StageAnswer["gone"] => {
      const now = allocations.resolve(site);
      if (now?.id === site) return [];
      if (now === null) return [[number]];
      const into = numbers.get(now.id);
      if (into === undefined) throw new Error(`function store: ${fn.name} joined an allocation with one of another`);
      return [[number, into]];
    }),
  };
}

function replay({ answer, sites }: LiveAnswer, fn: IrFunction, state: StageState): IrFunction {
  const { allocations, counters, finished } = state;
  for (const [site, into] of answer.gone) {
    if (into === undefined) allocations.retire(sites[site]!);
    else allocations.alias(sites[site]!, sites[into]!);
  }
  for (const name of COUNTERS) counters[name] += answer.counted[name];
  const result = answer.fn ?? fn;
  if (answer.finished) finished.add(result);
  return result;
}
