// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The clean-up round: fold constants, reuse values, drop dead code, join blocks. (#1167a)

import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { IrFunction } from "../nodes.js";
import type { FixedParts } from "../packed/fixed-parts.js";
import { onPacked } from "../packed/on-packed.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { foldConstants, type DecidedBranches, type ProgramAnswers } from "./constant-fold.js";
import { dropDeadCode } from "./dead-code.js";
import { joinBlocks } from "./simplify-cfg.js";

export interface CleanUpChoices {
  readonly registry?: AllocSiteRegistry;
  readonly decidedBranches?: DecidedBranches;
  /** Puts one value in the place of others like it, and answers whether it did. */
  readonly reuseValues?: (packed: PackedFunction) => boolean;
  /** Collects the functions with nothing left to clean up, which a later call returns at once. */
  readonly finished?: WeakSet<IrFunction>;
  /** Kept by a caller with many functions, whose instructions have their parts in common. */
  readonly parts?: FixedParts;
}

const MAX_ROUNDS = 10;

/**
 * `fn` after as many rounds as change something, up to a limit. The same reference if none does. With `answers`, only a
 * function that they change is cleaned up, in the same reading.
 */
export function cleanUp(fn: IrFunction, choices: CleanUpChoices = {}, answers?: ProgramAnswers): IrFunction {
  const { finished, parts } = choices;
  if (answers === undefined && finished?.has(fn)) return fn;
  let rounds = MAX_ROUNDS;
  const clean = onPacked(
    fn,
    (packed) => {
      if (answers !== undefined && !foldConstants(packed, { ...choices, answers })) return false;
      rounds = cleanUpRounds(packed, choices);
      return answers !== undefined || rounds > 0;
    },
    parts,
  );
  if (rounds < MAX_ROUNDS) finished?.add(clean);
  return clean;
}

/**
 * How many rounds changed something.
 *
 * A round that follows a change starts with the folding, since a reused value can be a constant. If nothing folds, the
 * passes behind it have only something to do where blocks are gone (#9544).
 */
function cleanUpRounds(packed: PackedFunction, { registry, decidedBranches, reuseValues }: CleanUpChoices): number {
  let blocksChanged = true;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const blockCount = packed.blocks.length;
    let changed = foldConstants(packed, { registry, decidedBranches });
    if (!changed && !blocksChanged) return round;
    changed = reuseValues?.(packed) || changed;
    changed = dropDeadCode(packed, registry) || changed;
    changed = joinBlocks(packed) || changed;
    if (!changed) return round;
    blocksChanged = packed.blocks.length !== blockCount;
  }
  return MAX_ROUNDS;
}
