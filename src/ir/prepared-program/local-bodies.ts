// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) The command snapshot already owns the exact lowered functions, including shared class
// shapes. Keep local clean-up on that same graph. Every pass that reads other bodies still runs.
import type { AllocRegistrySnapshot } from "../analysis/alloc-registry.js";
import { asAllocSiteId, type IrFunction } from "../core/nodes.js";
import type { StageState } from "../function-objects/function-stage.js";
import type { GvnCounters } from "../passes/gvn-core.js";
import { sameInput } from "./same-input.js";

interface Run {
  readonly at: number;
  readonly bodies: readonly IrFunction[];
  readonly finished: readonly boolean[];
  readonly counted: GvnCounters;
  readonly before: readonly number[];
  readonly retired: readonly number[];
}

export interface LocalBodies {
  readonly variant: string;
  readonly initial: AllocRegistrySnapshot;
  readonly runs: readonly Run[];
}

interface Source {
  readonly functions: readonly IrFunction[];
  readonly bounds: readonly { readonly index: number }[];
  readonly site?: { readonly index: number } | undefined;
  locals?: LocalBodies | undefined;
}

// A local pass can remove allocation sites. Require every remaining site to be the original
// one, including its type and origin. Aliases, annotations and new sites require a fresh pass.
function retirements(initial: AllocRegistrySnapshot, now: AllocRegistrySnapshot) {
  if (now.size !== initial.size || now.metadata.length) return;
  const gone: number[] = [];
  for (let i = 0; i < now.size; i++) {
    const next = now.entries[i]!;
    const original = initial.entries[i]!;
    if (original.state !== "live") return;
    if (next.state === "retired") gone.push(i);
    else if (
      next.state !== "live" ||
      next.site.id !== original.site.id ||
      next.site.kind !== original.site.kind ||
      next.site.type !== original.site.type ||
      next.site.origin !== original.site.origin
    )
      return;
  }
  return gone;
}

function apply(run: Run, state: StageState, results: IrFunction[]) {
  const { allocations, counters, finished } = state;
  for (const id of run.retired) allocations.retire(asAllocSiteId(id));
  counters.functions += run.counted.functions;
  counters.merged += run.counted.merged;
  counters.poisoned += run.counted.poisoned;
  for (const [i, fn] of run.bodies.entries()) {
    if (run.finished[i]) finished.add(fn);
    results.push(fn);
  }
}

/** Split at source functions which may change. Check the registry again after each one:
 * folding a different arm may have retired a different set of sites. */
export function localBodies(
  functions: readonly IrFunction[],
  variant: string,
  state: StageState,
  run: (fn: IrFunction) => IrFunction,
  source: Source | undefined,
  prior: Source | undefined,
) {
  if (
    !source?.bounds.length ||
    source.functions.length !== functions.length ||
    functions.some((fn, i) => fn !== source.functions[i] || state.finished.has(fn))
  )
    return functions.map(run);
  const edits = new Set(source.bounds.map((site) => site.index));
  if (source.site) edits.add(source.site.index);
  for (const index of edits) if (!functions[index]) return functions.map(run);
  const { allocations, counters, finished } = state;
  // Limit how much registry data we copy, even with many mutable owners.
  if ((edits.size + 1) * (1 + allocations.size) > 65536) return functions.map(run);
  const initial = allocations.snapshot();
  if (initial.metadata.length || initial.entries.some((row) => row.state !== "live")) return functions.map(run);
  const saved = new Map<number, Run>();
  if (prior?.locals?.variant === variant && sameInput(prior.locals.initial, initial))
    for (const row of prior.locals.runs) saved.set(row.at, row);
  const output: IrFunction[] = [];
  const runs: Run[] = [];
  const gone = () => retirements(initial, allocations.snapshot());

  function span(end: number) {
    const at = output.length;
    if (at === end) return;
    const input = functions.slice(at, end);
    const before = at === 0 ? [] : gone();
    const last = saved.get(at);
    if (
      last &&
      before &&
      prior &&
      last.bodies.length === input.length &&
      input.every((fn, i) => fn === prior.functions[at + i]) &&
      before.length === last.before.length &&
      before.every((id, i) => id === last.before[i])
    ) {
      apply(last, state, output);
      runs.push(last);
      return;
    }
    const start = { ...counters };
    const bodies = input.map(run);
    for (const fn of bodies) output.push(fn);
    const after = before && gone();
    if (!before || !after) return;
    const already = new Set(before);
    runs.push({
      at,
      before,
      retired: after.filter((id) => !already.has(id)),
      bodies,
      finished: bodies.map((fn) => finished.has(fn)),
      counted: {
        functions: counters.functions - start.functions,
        merged: counters.merged - start.merged,
        poisoned: counters.poisoned - start.poisoned,
      },
    });
  }

  for (const index of [...edits].sort((a, b) => a - b)) {
    span(index);
    output.push(run(functions[index]!));
  }
  span(functions.length);
  if (runs.length) source.locals = { variant, initial, runs };
  return output;
}
