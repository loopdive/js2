// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9209) What is known of the evaluation of a module graph (§16.2.1.6.1.3) before the program runs, over whatever the
 * caller's modules are: the order in which an evaluation of one module starts those it needs, the cycles, and the
 * modules each may have to wait for. Which `import()` comes first, and so where a cycle is entered, the run time decides.
 */
import { strongComponents } from "../../shared/contracts/strong-components.js";
import { evaluationOrder } from "./module-evaluation-order.js";

/** A module another one may wait for. */
export interface ModuleWait<T> {
  readonly module: T;
  /** Both are on one cycle: the wait is on `module` only where it started first. */
  readonly inCycle: boolean;
}

export interface AsyncModuleGraph<T> {
  readonly modules: readonly T[];
  /** The modules an evaluation of `module` starts, in order, itself last. */
  orderFrom(module: T): readonly T[];
  /** `module` and the modules on a cycle with it. Its evaluation completes with the last of them to start. */
  cycleOf(module: T): readonly T[];
  /** Of another cycle a module waits for every member: that is when the cycle's root completes. */
  waitsOf(module: T): readonly ModuleWait<T>[];
}

/** The graph that `roots` reach. */
export function asyncModuleGraph<T>(roots: Iterable<T>, requested: (module: T) => readonly T[]): AsyncModuleGraph<T> {
  const modules = evaluationOrder(roots, requested);
  const cycles = new Map(
    strongComponents(modules, requested).flatMap((cycle) => cycle.map((member) => [member, cycle] as const)),
  );
  const cycleOf = (module: T): readonly T[] => cycles.get(module)!;
  return {
    modules,
    orderFrom: (module) => evaluationOrder([module], requested),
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
  };
}
