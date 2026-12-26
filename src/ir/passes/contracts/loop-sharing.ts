// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which loops are worth dividing (`share-loops.ts`). */
export interface LoopSharing {
  /** How many IR instructions a loop runs at least to be divided. */
  readonly leastWork: number;
}

/** For threads: waking one that sleeps costs as much as some ten thousand instructions. */
export const THREAD_SHARING: LoopSharing = { leastWork: 200_000 };
