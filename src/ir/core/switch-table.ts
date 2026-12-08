// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Range shared by numeric switch selection and its Wasm jump table. Null denotes the default clause. */
export function denseI32SwitchRange(tests: readonly (number | null)[]): { min: number; span: number } | null {
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (const test of tests) {
    if (test === null) continue;
    if (!Number.isInteger(test) || test < -0x80000000 || test > 0x7fffffff) return null;
    min = Math.min(min, test);
    max = Math.max(max, test);
    count++;
  }
  const span = max - min + 1;
  return count >= 2 && span <= 128 ? { min, span } : null;
}
