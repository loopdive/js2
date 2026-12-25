// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** One of `choices`. */
export type SeededPick = <T>(choices: readonly T[]) => T;

/** Picks that depend on `seed` alone. */
export function seededPick(seed: number): SeededPick {
  let state = (seed * 2654435761) >>> 0;
  return (choices) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return choices[(state >>> 8) % choices.length]!;
  };
}
