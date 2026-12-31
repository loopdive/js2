// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7106) Which numbers and which string keys are array indices (§10.4.2).

/** 2^32 − 1 — the exclusive upper bound on array indices, itself not one (§10.4.2). */
export const MAX_ARRAY_INDEX_EXCLUSIVE = 4294967295;

/**
 * `true` when `n`'s property key (`ToString(n)`) is an array index.
 *
 * `-0` counts: `ToString(-0)` is `"0"`, and `0` is an index. `Number.isInteger`
 * accepts `-0` and `-0 >= 0` holds, so the plain arithmetic is already right.
 */
export function isArrayIndexNumber(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n < MAX_ARRAY_INDEX_EXCLUSIVE;
}

/**
 * The array index a STRING property key names, else `undefined`: §10.4.2's
 * `ToString(ToUint32(k)) === k` and not 2^32 − 1. `"00"`, `"-0"`, `"1.0"`,
 * `" 1"`, `""` and `"4294967295"` name none.
 */
export function arrayIndexOfKey(key: string): number | undefined {
  const n = Number(key);
  return isArrayIndexNumber(n) && String(n) === key ? n : undefined;
}
