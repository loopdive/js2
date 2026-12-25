// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8751) The well-known Symbols a built-in object lacks. A realm may hold an object in part, so a key it did not store
 * can be one it left out. The catalog row and `realm-unlisted-members.ts` name every Symbol key an object owns. The
 * global object has none: no host gives it a tag.
 */
import { NATIVE_REALM_CATALOG } from "./native-realm-catalog.js";
import { unlistedProperties } from "./realm-unlisted-members.js";
import { WELL_KNOWN_SYMBOL_IDS } from "./well-known-symbols.js";

/** The ids of the well-known Symbols the object of the catalog row `id` does not own initially. */
export function absentSymbolIds(id: string): readonly number[] {
  const row = NATIVE_REALM_CATALOG.intrinsics.find((candidate) => candidate.id === id)!;
  const own = new Set<string>();
  for (const { key } of [...row.properties, ...unlistedProperties(id)]) if (key.kind === "symbol") own.add(key.value);
  return Object.entries(WELL_KNOWN_SYMBOL_IDS).flatMap(([name, symbol]) => (own.has(`Symbol.${name}`) ? [] : [symbol]));
}
