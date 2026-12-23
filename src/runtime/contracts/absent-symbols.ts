// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8751) The well-known Symbols a built-in object lacks. A realm may hold an object in part, so a key it did not store
 * can be one it left out. The catalog row and `realm-unlisted-members.ts` name every Symbol key an object owns, but for
 * the exceptions here.
 */
import {
  ASYNC_ITERATOR_PROTOTYPE_ID,
  GLOBAL_OBJECT_ID,
  ITERATOR_PROTOTYPE_ID,
  NATIVE_REALM_CATALOG,
} from "./native-realm-catalog.js";
import { unlistedProperties } from "./realm-unlisted-members.js";
import { WELL_KNOWN_SYMBOL_IDS, type WellKnownSymbolName } from "./well-known-symbols.js";

/** The global object's tag is the host's; `@@dispose` and `@@asyncDispose` came with ES2026. */
const NOWHERE_LISTED: ReadonlyMap<string, readonly WellKnownSymbolName[]> = new Map([
  [GLOBAL_OBJECT_ID, ["toStringTag"]],
  [ITERATOR_PROTOTYPE_ID, ["dispose"]],
  [ASYNC_ITERATOR_PROTOTYPE_ID, ["asyncDispose"]],
]);

/** The ids of the well-known Symbols the object of the catalog row `id` does not own initially. */
export function absentSymbolIds(id: string): readonly number[] {
  const row = NATIVE_REALM_CATALOG.intrinsics.find((candidate) => candidate.id === id)!;
  const own = new Set(NOWHERE_LISTED.get(id)?.map((name) => `Symbol.${name}`));
  for (const { key } of [...row.properties, ...unlistedProperties(id)]) if (key.kind === "symbol") own.add(key.value);
  return Object.entries(WELL_KNOWN_SYMBOL_IDS).flatMap(([name, symbol]) => (own.has(`Symbol.${name}`) ? [] : [symbol]));
}
