// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9184) How often each function of a program is taken to run, when nothing was measured. `prepared-call-frequency.ts`
// weighs calls for inlining and stops at 4096, so it cannot rank a whole program.

import { strongComponents } from "../../shared/contracts/strong-components.js";

/** A call that stands `depth` loops deep in its function. */
export interface CallPlace<Id> {
  readonly callee: Id;
  readonly depth: number;
}

/** How often a loop is taken to run its body. */
const PASSES = 10;
/**
 * More says less: against the measured time of acorn, js-yaml, markdown-it, semver and uuid (2026-12-25), the ranking by
 * estimated cost was better with this limit than with 1e6 or without the callers.
 */
const MOST_RUNS = 100;

export const runsAt = (functionRuns: number, depth: number): number =>
  Math.min(MOST_RUNS, functionRuns * PASSES ** depth);

/**
 * A function is taken to run as often as the busiest place that calls it, and at least once. Functions that call each
 * other in a circle are one loop, however many loops the circle goes through.
 */
export function estimatedRuns<Id>(calls: ReadonlyMap<Id, readonly CallPlace<Id>[]>): ReadonlyMap<Id, number> {
  const callees = (id: Id): Id[] => calls.get(id)!.flatMap(({ callee }) => (calls.has(callee) ? [callee] : []));
  const runs = new Map([...calls.keys()].map((id) => [id, 1]));
  for (const circle of strongComponents(calls.keys(), callees).reverse()) {
    const members = new Set(circle);
    const isCircle = circle.some((id) => callees(id).some((callee) => members.has(callee)));
    const own = runsAt(Math.max(...circle.map((id) => runs.get(id)!)), isCircle ? 1 : 0);
    for (const id of circle) {
      runs.set(id, own);
      for (const { callee, depth } of calls.get(id)!)
        if (calls.has(callee) && !members.has(callee))
          runs.set(callee, Math.max(runs.get(callee)!, runsAt(own, depth)));
    }
  }
  return runs;
}
