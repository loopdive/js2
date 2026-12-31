// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Let the command line register its store without loading the optimizer.

import type { Bound } from "../analysis/observed-bound.js";
import type { AllocRegistrySnapshot } from "../analysis/alloc-registry.js";
import type { SavedOutputProgram } from "./output-program.js";
import type { GvnCounters } from "../passes/gvn-core.js";
import type { PreparedIrProgramProducerInput } from "../program/prepared-contracts.js";
import type { IrProgramOptimizationResult } from "./program-middleend-ir.js";

export interface SavedOptimization {
  readonly bound?: { literal: Bound; excluded: number[] };
  readonly input: { question: unknown; ir: PreparedIrProgramProducerInput["ir"] };
  readonly result: IrProgramOptimizationResult;
  readonly allocations: AllocRegistrySnapshot;
  readonly counted: GvnCounters;
  readonly source?: SavedOutputProgram;
}

// A command with no text to optimize can still keep a source comparison.
// Its revision has no middle-end result to adopt.
type Stored = SavedOptimization | { source: SavedOutputProgram; input?: never };

export interface OptimizationStore {
  read(brand: symbol): Stored | undefined;
  write(brand: symbol, value: Stored): void;
}

interface Invocation {
  bound?: Bound;
  store: OptimizationStore;
  source?: SavedOutputProgram;
  previous?: Stored | null;
  preparePasses?: () => void;
  pending?: () => void;
}

export let invocation: Invocation | undefined;

// Source preparation and optimization consult the same committed revision.
export function readOptimization(active: Invocation, brand: symbol) {
  if (active.previous === undefined) active.previous = active.store.read(brand) ?? null;
  return active.previous;
}

/** The CLI has exactly one build. Publish only after that build succeeded. */
export function storeOptimization(store: OptimizationStore, preparePasses?: (combined: boolean) => void) {
  // Source reuse, optimization reuse and a first proven literal can all
  // request the downstream store. Register it only once per command.
  const active: Invocation = { store };
  if (preparePasses)
    active.preparePasses = () => {
      active.preparePasses = undefined;
      preparePasses(active.bound !== undefined || active.source?.site !== undefined);
    };
  invocation = active;
  return (success: boolean) => {
    if (invocation !== active) return;
    invocation = undefined;
    if (success) active.pending?.();
  };
}
