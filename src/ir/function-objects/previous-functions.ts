// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) One watch session. At the local stages and when folding global reads, an unchanged body gets its
// previous answer, with the same identity. The inliner can then compare its actual copy plan by identity.

import { watchFunctions, watchSession } from "../../shared/contracts/watch-session.js";
import type { AllocSite } from "../analysis/alloc-registry.js";
import type { AllocSiteId, IrConst, IrFunction, IrInstrCall } from "../core/nodes.js";
import type { GvnCounters } from "../passes/gvn-core.js";
import type { StageState } from "./function-stage.js";

type Reads = readonly (IrConst | undefined)[];
type Step = (fn: IrFunction) => IrFunction;
interface Answer {
  readonly input: IrFunction;
  readonly wasFinished: boolean;
  readonly sites: readonly AllocSite[];
  readonly reads?: Reads;
  readonly result: IrFunction;
  readonly finished: boolean;
  readonly counted: GvnCounters;
  readonly cost: number;
}

interface Copy {
  readonly original: IrInstrCall;
  readonly body: { readonly fn: IrFunction };
  readonly args: readonly number[];
  readonly fold: unknown;
}
interface Expansion {
  readonly caller: IrFunction;
  readonly calls: readonly IrInstrCall[];
  readonly bodies: readonly IrFunction[];
  readonly result: IrFunction;
  readonly cost: number;
}

export type LocalStage = "before inlining" | "unrolled" | "after inlining" | "finished";

class Revision {
  readonly valid = new WeakSet<IrFunction>();
  readonly stages = new Map<string, Map<string, Answer>>();
  readonly copies = new Map<string, Expansion>();
  // Bound retained data even for a generated program with many large strings or deeply nested types.
  remaining = 1_000_000;
  constructor(readonly choices: string) {}
}

export { watchFunctions };

const revisions = new WeakMap<object, Revision>();

export function previousFunctions(choices: string, state: StageState) {
  const session = watchSession();
  if (!session) return;
  const previous = revisions.get(session);
  const current = new Revision(choices);
  revisions.set(session, current);
  return new Rebuild(previous?.choices === choices ? previous : undefined, current, state);
}

export class Rebuild {
  /** Eligible bodies of this build only. A program pass that changes one gives it a new identity. */
  readonly #plain = new WeakSet<IrFunction>();
  readonly #expanded = new WeakSet<IrFunction>();

  constructor(
    private readonly previous: Revision | undefined,
    private readonly current: Revision,
    private readonly state: StageState,
  ) {}

  /** A structural check can follow the same immutable body. Checks of this program's allocation registry cannot. */
  validated(fn: IrFunction, check: Step): IrFunction {
    if (!this.previous?.valid.has(fn)) check(fn);
    this.current.valid.add(fn);
    return fn;
  }

  /** `after copies` sees only bodies the inliner made, so the caller's original body cannot be the input. */
  stage(name: LocalStage | "after copies", run: Step): Step;
  stage(name: "global reads", run: Step, depends: (fn: IrFunction) => Reads): Step;
  stage(name: string, run: Step, depends?: (fn: IrFunction) => Reads): Step {
    const old = this.previous?.stages.get(name);
    const next = new Map<string, Answer>();
    this.current.stages.set(name, next);
    const { allocations, finished, counters } = this.state;
    // Only sites unchanged by this stage. Compare the full live record, including the type and origin.
    const live = (site: AllocSite) => sameData(site, allocations.resolve(site.id));
    const remember = (answer: Answer) => {
      next.set(answer.input.unitId, answer);
      this.current.remaining -= answer.cost;
      // Only bodies without allocations can be copied without forking sites.
      if ((name === "before inlining" || depends) && !answer.sites.length) this.#plain.add(answer.result);
    };
    return (fn) => {
      if (
        this.current.remaining <= 0 ||
        fn.asyncPlan ||
        "asyncRuntime" in fn ||
        (name === "after copies" && !this.#expanded.has(fn))
      )
        return run(fn);
      const reads = depends?.(fn);
      const wasFinished = finished.has(fn);
      const last = old?.get(fn.unitId);
      if (
        last &&
        wasFinished === last.wasFinished &&
        (last.input === fn || (!depends && name !== "after copies" && sameData(last.input, fn))) &&
        last.sites.every(live) &&
        sameData(last.reads, reads)
      ) {
        counters.functions += last.counted.functions;
        counters.merged += last.counted.merged;
        counters.poisoned += last.counted.poisoned;
        // The range solver knows this build's input by identity. Preserve it when unrolling made no change.
        const result = name === "unrolled" && last.result === last.input ? fn : last.result;
        if (last.finished) finished.add(result);
        remember(last);
        return result;
      }
      const ids: AllocSiteId[] = [];
      let inputCost = costOf(fn, 0, ids) + (reads ? costOf(reads) : 0);
      if (!Number.isFinite(inputCost)) return run(fn);
      const sites: AllocSite[] = [];
      for (const id of ids) {
        const site = allocations.resolve(id);
        if (!site || site.id !== id) return run(fn);
        inputCost += costOf(site);
        sites.push(site);
      }
      if (inputCost > this.current.remaining) return run(fn);
      const start = allocations.size;
      const { functions, merged, poisoned } = counters;
      const result = run(fn);
      // Forking, retiring, aliasing or retyping a site needs the stage to run again in the new registry.
      if (allocations.size !== start || sites.some((site) => allocations.resolve(site.id) !== site)) return result;
      const outputs: AllocSiteId[] = [];
      const cost = result === fn ? inputCost : inputCost + costOf(result, 0, outputs);
      if (outputs.length) {
        const inputs = new Set(ids);
        if (outputs.some((id) => !inputs.has(id))) return result;
      }
      if (cost <= this.current.remaining) {
        const counted = {
          functions: counters.functions - functions,
          merged: counters.merged - merged,
          poisoned: counters.poisoned - poisoned,
        };
        remember({ input: fn, wasFinished, result, finished: finished.has(result), counted, cost, sites, reads });
      }
      return result;
    };
  }

  /** The call graph, recursion, budgets, specializations and hotness have already selected these exact bodies.
   * Direct unmodified calls carry their own arguments and sites. No allocation can be forked or retired here. */
  inline(caller: IrFunction, copies: ReadonlyMap<number, Copy>, run: () => IrFunction): IrFunction {
    if (!this.#plain.has(caller) || this.current.remaining <= 0) return run();
    const calls: IrInstrCall[] = [],
      bodies: IrFunction[] = [];
    for (const { original, body, args, fold } of copies.values()) {
      if (fold !== undefined || args !== original.args || !this.#plain.has(body.fn)) return run();
      calls.push(original);
      bodies.push(body.fn);
    }
    const last = this.previous?.copies.get(caller.unitId);
    let entry: Expansion;
    if (
      last &&
      last.caller === caller &&
      last.calls.length === calls.length &&
      calls.every((call, i) => call === last.calls[i] && bodies[i] === last.bodies[i])
    ) {
      entry = last;
    } else {
      const result = run();
      if (result === caller) return result;
      const cost = costOf(result);
      if (cost > this.current.remaining) return result;
      entry = { caller, calls, bodies, result, cost };
    }
    this.current.remaining -= entry.cost;
    this.current.copies.set(caller.unitId, entry);
    this.#plain.add(entry.result);
    this.#expanded.add(entry.result);
    return entry.result;
  }
}

// Only ordinary compiler data, with no mutable registry, class shape or embedding identity. Bail out on long paths
// and very large trees. A numeric NaN may carry distinct bits even where Object.is would answer true.
function costOf(value: unknown, depth = 0, ids?: AllocSiteId[]): number {
  if (typeof value === "string") return 1 + value.length / 8;
  if (typeof value === "number") return Number.isNaN(value) ? Infinity : 1;
  if (value === null || typeof value !== "object")
    return typeof value === "function" || typeof value === "symbol" ? Infinity : 1;
  if (depth > 40 || Object.getPrototypeOf(value) !== (Array.isArray(value) ? Array.prototype : Object.prototype))
    return Infinity;
  let cost = 1;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return Infinity;
    const field = (value as Record<string, unknown>)[key];
    if (key === "alloc" && field !== undefined) {
      if (!ids || typeof field !== "number") return Infinity;
      ids.push(field as AllocSiteId);
    }
    if (key === "valueCount" && typeof field === "number") cost += field;
    cost += costOf(field, depth + 1, ids);
    if (cost > 8192) return Infinity;
  }
  return cost;
}

/** Compare the entire input, including names, source places, effects, and the sign of a zero. The left input has
 * already passed costOf. IR records are plain data and the compiler never changes a body in place. */
function sameData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object" ||
    Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)
  )
    return false;
  const keys = Reflect.ownKeys(left);
  const other = Reflect.ownKeys(right);
  if (keys.length !== other.length) return false;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (key !== other[i] || !sameData(Reflect.get(left, key), Reflect.get(right, key))) return false;
  }
  return true;
}
