// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Canonical carrier IDs shared with the retained compiler's well-known Symbols. */
export const WELL_KNOWN_SYMBOL_IDS = Object.freeze({
  iterator: 1,
  hasInstance: 2,
  toPrimitive: 3,
  toStringTag: 4,
  species: 5,
  isConcatSpreadable: 6,
  match: 7,
  replace: 8,
  search: 9,
  split: 10,
  unscopables: 11,
  asyncIterator: 12,
  dispose: 13,
  asyncDispose: 14,
  matchAll: 15,
} as const);

export type WellKnownSymbolName = keyof typeof WELL_KNOWN_SYMBOL_IDS;

/** The names of all well-known symbols. */
export const WELL_KNOWN_SYMBOLS: ReadonlySet<WellKnownSymbolName> = new Set(
  Object.keys(WELL_KNOWN_SYMBOL_IDS) as WellKnownSymbolName[],
);

/** The well-known symbol `name` spells (as the member of `Symbol`: `iterator`), if it is one. */
export const wellKnownSymbolNamed = (name: string): WellKnownSymbolName | undefined =>
  Object.hasOwn(WELL_KNOWN_SYMBOL_IDS, name) ? (name as WellKnownSymbolName) : undefined;

export function wellKnownSymbolId(name: string): number | undefined {
  const known = wellKnownSymbolNamed(name);
  return known === undefined ? undefined : WELL_KNOWN_SYMBOL_IDS[known];
}

/**
 * (#5142) Reverse of {@link wellKnownSymbolId}: the JavaScript spelling of a well-known symbol id (`7` → `"match"`),
 * derived from the table so a new well-known symbol needs no second mapping.
 */
export function wellKnownSymbolName(id: number): WellKnownSymbolName | undefined {
  return (Object.keys(WELL_KNOWN_SYMBOL_IDS) as WellKnownSymbolName[]).find(
    (name) => WELL_KNOWN_SYMBOL_IDS[name] === id,
  );
}

/**
 * Well-known-symbol id of a `@@` member key, or undefined for an ordinary string member. Both spellings occur:
 * `@@<id>` (the glue CSVs) and `@@<name>` (`resolveComputedKeyExpression`'s, e.g. `@@iterator`).
 */
export function symbolMemberKeyId(member: string): number | undefined {
  if (!member.startsWith("@@")) return undefined;
  const tail = member.slice(2);
  const id = /^\d+$/.test(tail) ? Number(tail) : wellKnownSymbolId(tail);
  return id !== undefined && Number.isInteger(id) ? id : undefined;
}
