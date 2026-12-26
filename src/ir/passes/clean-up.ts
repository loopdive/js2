// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The clean-up round: fold constants, reuse values, drop dead code, join blocks. (#1167a)

import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { IrFunction } from "../nodes.js";
import { constantFold, type DecidedBranches } from "./constant-fold.js";
import { deadCode } from "./dead-code.js";
import { simplifyCFG } from "./simplify-cfg.js";

export interface CleanUpChoices {
  readonly registry?: AllocSiteRegistry;
  readonly decidedBranches?: DecidedBranches;
  readonly reuseValues?: (fn: IrFunction) => IrFunction;
  /** Collects the functions with nothing left to clean up, which a later call returns at once. */
  readonly finished?: Set<IrFunction>;
}

const MAX_ROUNDS = 10;

/**
 * `fn` after as many rounds as change something, up to a limit. The same reference if none does.
 *
 * A round that follows a change starts with the folding, since a reused value can be a constant. If nothing folds, the
 * passes behind it have only something to do where blocks are gone (#9544).
 */
export function cleanUp(fn: IrFunction, choices: CleanUpChoices = {}): IrFunction {
  const { registry, decidedBranches, reuseValues, finished } = choices;
  let current = fn;
  let blocksChanged = true;
  for (let round = 0; round < MAX_ROUNDS && !finished?.has(current); round++) {
    const folded = constantFold(current, registry, decidedBranches);
    const settled = folded === current && !blocksChanged;
    const next: IrFunction = settled ? current : simplifyCFG(deadCode(reuseValues?.(folded) ?? folded, registry));
    if (next === current) {
      finished?.add(current);
      break;
    }
    blocksChanged = next.blocks.length !== current.blocks.length;
    current = next;
  }
  return current;
}
