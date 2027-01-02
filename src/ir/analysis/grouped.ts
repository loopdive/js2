// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { listUnder } from "../../shared/contracts/list-under.js";

/** The entries of `rows` by what `keyOf` answers. */
export function grouped<K, T>(rows: Iterable<T>, keyOf: (row: T) => K): (key: K) => readonly T[] {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    listUnder(groups, key, row);
  }
  return (key) => groups.get(key) ?? [];
}
