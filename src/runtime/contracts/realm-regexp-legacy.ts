// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8150, #9545) %RegExp%'s legacy static accessors (`RegExp.$1`, `RegExp.input`, …; the legacy RegExp features proposal,
 * which V8 ships): the parts of the last match, each getter-only but `input` and `$_`.
 */
import {
  accessor,
  accessorFunction,
  type NativeRealmIntrinsic,
  type NativeRealmProperty,
} from "./realm-catalog-rows.js";

/** The capture slots a part lies between: a group has two, the match itself being group 0. */
export interface RegExpLegacySlots {
  /** Without it the part begins where the subject does. */
  readonly from?: number;
  /** Without it the part ends where the subject does. */
  readonly to?: number;
}
export type RegExpLegacyPart = "input" | "lastParen" | RegExpLegacySlots;

const group = (index: number): RegExpLegacySlots => ({ from: 2 * index, to: 2 * index + 1 });
/** Each part with its names, in the order of the properties. */
export const REGEXP_LEGACY_PARTS: readonly (readonly [names: readonly string[], part: RegExpLegacyPart])[] = [
  [["input", "$_"], "input"],
  [["lastMatch", "$&"], group(0)],
  [["lastParen", "$+"], "lastParen"],
  [["leftContext", "$`"], { to: 0 }],
  [["rightContext", "$'"], { from: 1 }],
  ...Array.from({ length: 9 }, (_, index) => [[`$${index + 1}`], group(index + 1)] as const),
];

export const REGEXP_LEGACY_NAMES: ReadonlySet<string> = new Set(REGEXP_LEGACY_PARTS.flatMap(([names]) => names));
export const REGEXP_LEGACY_SETTABLE: readonly string[] = REGEXP_LEGACY_PARTS.flatMap(([names, part]) =>
  part === "input" ? names : [],
);
export const regexpLegacyId = (half: "get" | "set", name: string): string => `%${half} RegExp.${name}%`;
/** (#9545) The setters: the program converts the value, so they run there (`program-accessors.ts`). */
export const REGEXP_INPUT_SETTER_IDS: readonly string[] = REGEXP_LEGACY_SETTABLE.map((name) =>
  regexpLegacyId("set", name),
);
const ACCESSORS = [...REGEXP_LEGACY_NAMES].map((name) => ({
  name,
  get: regexpLegacyId("get", name),
  set: REGEXP_LEGACY_SETTABLE.includes(name) ? regexpLegacyId("set", name) : undefined,
}));
export const REGEXP_LEGACY_PROPERTIES: readonly NativeRealmProperty[] = ACCESSORS.map(({ name, get, set }) =>
  accessor(name, get, set),
);
export const REGEXP_LEGACY_ROWS: readonly NativeRealmIntrinsic[] = ACCESSORS.flatMap(({ name, get, set }) => [
  accessorFunction("get", get, name, `RegExp.${name}`, ["GetLegacyRegExpStaticProperty"], "native"),
  ...(set === undefined
    ? []
    : [accessorFunction("set", set, name, `RegExp.${name}`, ["SetLegacyRegExpStaticProperty"])]),
]);
export const REGEXP_LEGACY_STATIC_IDS: readonly string[] = REGEXP_LEGACY_ROWS.map(({ id }) => id);
