// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * First match in an append-only list with stable keys. Index each row at most
 * once, and only on demand. A miss today can match a row appended later.
 */
export function firstAppendedBy<T extends object, K extends string>(rows: readonly T[], keyOf: (row: T) => K) {
  const first = new Map<K, T>();
  let cursor = 0;
  return (key: K): T | undefined => {
    const known = first.get(key);
    if (known) return known;
    while (cursor < rows.length) {
      const row = rows[cursor++]!;
      const id = keyOf(row);
      if (!first.has(id)) first.set(id, row);
      if (id === key) return row;
    }
    return undefined;
  };
}
