// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** An evaluation that meets choices, run once for every way through them. */

/** One of `options`: the first in the first run, and each other in a run of its own. */
export type Choose = <T>(options: readonly T[]) => T;

/** Thrown by an evaluation whose choices lead to no value. */
export class NoSuchWay extends Error {}

/** The time that one call may take; the ways after these stay unguessed. */
const MAX_WAYS = 2048;

/** What `evaluate` answers on each way through its choices, in the order of their options. */
export function everyChoice<R>(evaluate: (choose: Choose) => R): readonly R[] {
  const answers: R[] = [];
  /** The option taken at each choice, and how many there were. */
  const way: { taken: number; readonly of: number }[] = [];
  for (let run = 0; run < MAX_WAYS; run++) {
    let at = 0;
    try {
      answers.push(
        evaluate((options) => {
          if (options.length === 0) throw new NoSuchWay();
          const step = way[at] ?? { taken: 0, of: options.length };
          way[at++] = step;
          return options[step.taken]!;
        }),
      );
    } catch (error) {
      if (!(error instanceof NoSuchWay)) throw error;
    }
    way.length = at;
    while (way.length > 0 && way.at(-1)!.taken + 1 === way.at(-1)!.of) way.pop();
    if (way.length === 0) return answers;
    way.at(-1)!.taken++;
  }
  return answers;
}
