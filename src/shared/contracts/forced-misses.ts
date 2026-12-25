// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * A run-time check guesses what a value will be: a hit takes a fast path, a miss the slow one, which is right for every
 * value. A program whose guesses always hold never runs its slow paths, so a wrong one stays unseen. A test compile
 * makes chosen checks miss, and the program must still answer the same.
 */
export interface ForcedMisses {
  /** Every how many checks one misses, in the order they are built. */
  readonly every: number;
  /** The first check that misses, counted from 0. */
  readonly first: number;
}

let forced: { readonly plan: ForcedMisses; built: number } | undefined;

/** Run `compile`, which has to be synchronous, with the checks that `plan` names missing. */
export function withForcedMisses<T>(plan: ForcedMisses | undefined, compile: () => T): T {
  const outer = forced;
  forced = plan && { plan, built: 0 };
  try {
    return compile();
  } finally {
    forced = outer;
  }
}

/** Asked once where a check is built. True: build only its slow path, whose own checks ask again. */
export function forcesMiss(): boolean {
  if (forced === undefined) return false;
  const { every, first } = forced.plan;
  const check = forced.built++;
  return check >= first && (check - first) % every === 0;
}
