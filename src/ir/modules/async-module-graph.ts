// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9209) What is known of the evaluation of a module graph (§16.2.1.6.1.3) before the program runs, over whatever the
 * caller's modules are: the cycles, and the modules each may have to wait for. Which `import()` comes first, and so where a
 * cycle is entered, the run time decides.
 */
import { strongComponents } from "../../shared/contracts/strong-components.js";
import { evaluationOrder } from "../../shared/evaluation-order.js";

/** One of a module's requests, in source order. (#9542) That of `import defer` is `deferred`. */
export interface GraphRequest<T> {
  readonly module: T;
  readonly deferred: boolean;
}

/** A module another one may wait for. */
export interface ModuleWait<T> {
  readonly module: T;
  /** Both are on one cycle: the wait is on `module` only where it started first. */
  readonly inCycle: boolean;
}

export interface AsyncModuleGraph<T> {
  readonly modules: readonly T[];
  requestsOf(module: T): readonly GraphRequest<T>[];
  /** `module` and the modules on a cycle with it. Its evaluation completes with the last of them to start. */
  cycleOf(module: T): readonly T[];
  /** Of another cycle a module waits for every member: that is when the cycle's root completes. */
  waitsOf(module: T): readonly ModuleWait<T>[];
  /** `module` and all it requests, deferred ones too, in the order a search depth first meets them. */
  reachableFrom(module: T): readonly T[];
}

/** The graph that `roots` reach. */
export function asyncModuleGraph<T>(
  roots: Iterable<T>,
  requestsOf: (module: T) => readonly GraphRequest<T>[],
  awaits: (module: T) => boolean,
): AsyncModuleGraph<T> {
  const requested = (module: T): readonly T[] => evaluatedRequests(module, requestsOf, awaits);
  const modules = evaluationOrder(roots, requested);
  const cycles = new Map(
    strongComponents(modules, requested).flatMap((cycle) => cycle.map((member) => [member, cycle] as const)),
  );
  const cycleOf = (module: T): readonly T[] => cycles.get(module)!;
  return {
    modules,
    requestsOf,
    cycleOf,
    waitsOf: (module) => {
      const others = new Set(requested(module).filter((other) => other !== module));
      const inCycle = [...others].filter((other) => cycleOf(other) === cycleOf(module));
      const outside = new Set([...others].filter((other) => !inCycle.includes(other)).flatMap(cycleOf));
      return [
        ...inCycle.map((other) => ({ module: other, inCycle: true })),
        ...[...outside].map((other) => ({ module: other, inCycle: false })),
      ];
    },
    reachableFrom: (module) => searched(module, (source) => requestsOf(source).map((request) => request.module)),
  };
}

/**
 * The modules whose evaluation that of `module` may start: those it requests, and in place of a deferred one the nearest
 * modules below it that await (GatherAsynchronousTransitiveDependencies), so that its first use can evaluate the rest at
 * once.
 */
export function evaluatedRequests<T>(
  module: T,
  requestsOf: (module: T) => readonly GraphRequest<T>[],
  awaits: (module: T) => boolean,
): readonly T[] {
  const below = (source: T): readonly T[] =>
    awaits(source) ? [] : requestsOf(source).map((request) => request.module);
  return requestsOf(module).flatMap((request) =>
    request.deferred ? searched(request.module, below).filter(awaits) : [request.module],
  );
}

/** `first` and all that `next` leads to from it, in the order a search depth first meets them. */
function searched<T>(first: T, next: (module: T) => readonly T[]): readonly T[] {
  const met = new Set<T>();
  const visit = (module: T): void => {
    if (met.has(module)) return;
    met.add(module);
    next(module).forEach(visit);
  };
  visit(first);
  return [...met];
}
