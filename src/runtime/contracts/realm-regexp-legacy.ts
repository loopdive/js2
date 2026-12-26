// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8150) The legacy static accessors of %RegExp% in the realm catalog (`RegExp.$1`, `RegExp.input`, …; the legacy RegExp
 * features proposal). (#9215) The program answers them for a receiver other than %RegExp% (`regexp-legacy-statics.ts`);
 * for %RegExp% itself the algorithm is unavailable.
 */
import {
  accessor,
  accessorFunction,
  type NativeRealmIntrinsic,
  type NativeRealmProperty,
} from "./realm-catalog-rows.js";

const legacyId = (half: "get" | "set", name: string): string => `%${half} RegExp.${name}%`;
/** The names with a setter, then those without one. */
const SETTABLE = ["input", "$_"];
const READ_ONLY = [
  ...["lastMatch", "$&", "lastParen", "$+", "leftContext", "$`", "rightContext", "$'"],
  ...Array.from({ length: 9 }, (_, index) => `$${index + 1}`),
];
/** The catalog id of each accessor function by its half, by the property's name. */
export const REGEXP_LEGACY_ACCESSORS: ReadonlyMap<string, { readonly get: string; readonly set?: string }> = new Map([
  ...SETTABLE.map((name) => [name, { get: legacyId("get", name), set: legacyId("set", name) }] as const),
  ...READ_ONLY.map((name) => [name, { get: legacyId("get", name) }] as const),
]);
export const REGEXP_LEGACY_STATIC_IDS: readonly string[] = [...REGEXP_LEGACY_ACCESSORS.values()].flatMap((ids) =>
  Object.values(ids),
);
export const REGEXP_LEGACY_PROPERTIES: readonly NativeRealmProperty[] = [...REGEXP_LEGACY_ACCESSORS].map(
  ([name, { get, set }]) => accessor(name, get, set),
);
export const REGEXP_LEGACY_ROWS: readonly NativeRealmIntrinsic[] = [...REGEXP_LEGACY_ACCESSORS].flatMap(
  ([name, { get, set }]) => [
    accessorFunction("get", get, name, `RegExp.${name}`, ["GetLegacyRegExpStaticProperty"]),
    ...(set === undefined
      ? []
      : [accessorFunction("set", set, name, `RegExp.${name}`, ["SetLegacyRegExpStaticProperty"])]),
  ],
);
