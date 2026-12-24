// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** The rows of each key, in order. A row without a key is left out. */
export function rowsByKey<K, T>(all: readonly T[], keyOf: (row: T) => K | undefined): ReadonlyMap<K, readonly T[]> {
  const rows = new Map<K, T[]>();
  for (const row of all) {
    const key = keyOf(row);
    if (key === undefined) continue;
    const same = rows.get(key);
    if (same) same.push(row);
    else rows.set(key, [row]);
  }
  return rows;
}
