// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9897) What a compiler that keeps running still knows of its last build. A step that looks at the whole program runs
// in every build. Behind it, each function that came out as in the last build is replaced by the object of that build.
// So the next step that looks at one function at a time finds its own answer, and nobody has to record what a function
// depends on: what an edit changes shows in the functions.
//
// Two builds number their allocation sites differently. A function of the last build keeps its numbers, and the sites of
// this build take them over, so this build hands out no number that the last one still uses.

import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { AllocSiteRegistry, type AllocSiteRow } from "../analysis/alloc-registry.js";
import { type AllocSiteId, type IrFunction, mapArray } from "../core/nodes.js";
import { addCounts, countedSince, type Counted, type StageState } from "../function-objects/function-stage.js";
import { pairedSites, SitePairs, sitesOf } from "./same-function.js";

type FunctionStep = (fn: IrFunction) => IrFunction;

interface StepAnswer {
  readonly result: IrFunction;
  readonly wasFinished: boolean;
  readonly finished: boolean;
  readonly counted: Counted;
  readonly rows: readonly AllocSiteRow[];
}

type Functions = ReadonlyMap<IrFunction["unitId"], IrFunction>;

/** The functions of a build at each place where they are handed on, and what the steps made of them. */
class Build {
  readonly functions = new Map<string, Functions>();

  constructor(readonly answers = new Map<string, WeakMap<IrFunction, StepAnswer>>()) {}

  /** Every site that one of these functions, or an answer about it, names. */
  sites(): ReadonlySet<AllocSiteId> {
    const sites = new Set<AllocSiteId>();
    const functions = new Set([...this.functions.values()].flatMap((all) => [...all.values()]));
    for (const fn of functions) {
      for (const site of sitesOf(fn)) sites.add(site);
      for (const answers of this.answers.values()) {
        const answer = answers.get(fn);
        if (!answer) continue;
        functions.add(answer.result);
        for (const { site } of answer.rows) sites.add(site);
      }
    }
    return sites;
  }
}

/** Undefined while nobody asked to remember builds. */
let last: Build | undefined;

/** Whether the compiles of this process start from what the one before left. It changes how long they take, not what they answer. */
export function rememberBuilds(remembers: boolean): void {
  last = remembers ? new Build() : undefined;
}

/** No site yet, and none that will get a number the last build still uses. */
export function newAllocations(): AllocSiteRegistry {
  const allocations = new AllocSiteRegistry();
  if (last) allocations.reserve(last.sites());
  return allocations;
}

export interface Rebuild {
  /** `functions` as they are at `place`, those of the last build where they are the same. */
  handOn(place: string, functions: readonly IrFunction[]): readonly IrFunction[];
  /** `step`, which asks for nothing but the function, with the answers it gave before. */
  once(name: string, step: FunctionStep): FunctionStep;
  /** Leaves this build to the next one. */
  finish(): void;
}

const FRESH: Rebuild = { handOn: (_, functions) => functions, once: (_, step) => step, finish: () => {} };

/** `variant` says everything but the function that the results of the steps depend on. */
export function rebuild(variant: string, state: StageState): Rebuild {
  if (!last) return FRESH;
  // Sources joined from several front ends have their own numbers.
  const before = state.allocations.reserve(last.sites()) ? last : new Build();
  const now = new Build(before.answers);
  return {
    handOn: (place, functions) => {
      const handed = sameAsBefore(functions, before.functions.get(place), state);
      now.functions.set(place, new Map(handed.map((fn) => [fn.unitId, fn])));
      return handed;
    },
    once: (name, step) => {
      const key = `${name} ${variant}`;
      let answers = before.answers.get(key);
      if (!answers) before.answers.set(key, (answers = new WeakMap()));
      return answeredOnce(key, step, answers, state);
    },
    finish: () => {
      last = now;
    },
  };
}

function sameAsBefore(
  functions: readonly IrFunction[],
  before: Functions | undefined,
  { allocations, finished }: StageState,
): readonly IrFunction[] {
  const taken = new SitePairs();
  const takes = (sites: SitePairs): boolean => {
    for (const [old, site] of sites)
      if (!taken.fit(old, site) || (old !== site && !taken.has(old) && allocations.resolve(old))) return false;
    return true;
  };
  return mapArray(functions, (fn) => {
    const old = before?.get(fn.unitId);
    const sites = old && pairedSites(old, fn);
    if (!sites || !takes(sites)) return fn;
    for (const [number, site] of sites) {
      if (number !== site && !taken.has(number)) allocations.renumber(site, number);
      taken.add(number, site);
    }
    if (finished.has(fn)) finished.add(old);
    return old;
  });
}

/** While the compiler checks itself, a known answer is made again and compared. */
function answeredOnce(
  name: string,
  step: FunctionStep,
  answers: WeakMap<IrFunction, StepAnswer>,
  { allocations, counters, finished }: StageState,
): FunctionStep {
  return (fn) => {
    const wasFinished = finished.has(fn);
    const known = answers.get(fn);
    const fits = known?.wasFinished === wasFinished;
    if (fits && !preparedValidationEnabled()) {
      allocations.write(known.rows);
      addCounts(counters, known.counted);
      if (known.finished) finished.add(known.result);
      return known.result;
    }
    const before = { ...counters };
    const { result, rows } = allocations.recorded(() => step(fn));
    if (fits && !pairedSites(known.result, result))
      throw new Error(`rebuild: ${name} has another result for ${fn.name}`);
    answers.set(fn, {
      result,
      rows,
      wasFinished,
      finished: finished.has(result),
      counted: countedSince(counters, before),
    });
    return result;
  };
}
