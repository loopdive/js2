// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8751) The well-known Symbols a built-in object lacks. A realm may hold an object in part, so a key it did not store
 * can be one it left out; the catalog row lists every Symbol key the object owns, but for the exceptions named here.
 */
import {
  DATE_PROTOTYPE_ID,
  GLOBAL_OBJECT_ID,
  ITERATOR_PROTOTYPE_ID,
  NATIVE_REALM_CATALOG,
  REGEXP_PROTOTYPE_ID,
} from "./native-realm-catalog.js";
import { WELL_KNOWN_SYMBOL_IDS, type WellKnownSymbolName } from "./well-known-symbols.js";

/** The Symbol keys an object owns that its row does not list. The global object's tag is the host's. */
const UNLISTED: ReadonlyMap<string, readonly WellKnownSymbolName[]> = new Map([
  [DATE_PROTOTYPE_ID, ["toPrimitive"]],
  [GLOBAL_OBJECT_ID, ["toStringTag"]],
  [ITERATOR_PROTOTYPE_ID, ["dispose"]],
  [REGEXP_PROTOTYPE_ID, ["match", "matchAll", "replace", "search"]],
]);

/** The ids of the well-known Symbols the object of the catalog row `id` does not own initially. */
export function absentSymbolIds(id: string): readonly number[] {
  const row = NATIVE_REALM_CATALOG.intrinsics.find((candidate) => candidate.id === id);
  if (row === undefined) return [];
  const own = new Set(UNLISTED.get(id)?.map((name) => `Symbol.${name}`));
  for (const { key } of row.properties) if (key.kind === "symbol") own.add(key.value);
  return Object.entries(WELL_KNOWN_SYMBOL_IDS).flatMap(([name, symbol]) => (own.has(`Symbol.${name}`) ? [] : [symbol]));
}
