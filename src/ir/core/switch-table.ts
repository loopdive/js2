// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

const MIN_I32 = -0x80000000;
const MAX_I32 = 0x7fffffff;

interface SwitchTableRange {
  readonly min: number;
  readonly span: number;
  readonly miss: number;
}

/** One range and a no-match discriminator for a dense table of signed i32 literals. */
export function switchTableRange(tests: readonly (number | null)[]): SwitchTableRange | undefined {
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (const test of tests) {
    if (test === null) continue;
    if (!Number.isInteger(test) || test < MIN_I32 || test > MAX_I32) return;
    min = Math.min(min, test);
    max = Math.max(max, test);
    count++;
  }
  const span = max - min + 1;
  if (count < 2 || span > 128) return;
  return { min, span, miss: min === MIN_I32 ? max + 1 : min - 1 };
}
