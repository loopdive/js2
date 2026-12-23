// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The %Intl% namespace object and its service constructors on the Prepared path (ECMA-402 §8-§11): Collator,
 * NumberFormat and DateTimeFormat, the services ECMA-402's first edition defines. The catalog's rows
 * (`native-realm-catalog.ts`) and the IR's algorithms read this one table.
 */
import type { RealmMethod } from "./realm-method.js";

/** One service constructor: its name under %Intl%, its prototype's methods and the getter of its bound function. */
export interface IntlService {
  readonly name: "Collator" | "NumberFormat" | "DateTimeFormat";
  readonly methods: readonly RealmMethod[];
  /** §10.3.3, §11.3.3, §15.3.3: the accessor whose getter answers the instance's bound `compare` / `format`. */
  readonly bound: "compare" | "format";
  /** The prototype's other string keys in the current ECMA-402, which the realm does not model: a read aborts. */
  readonly unmodelled: readonly string[];
}

const SUPPORTED_LOCALES_OF: RealmMethod = ["supportedLocalesOf", 1, ["CanonicalizeLocaleList", "SupportedLocales"]];
const RESOLVED_OPTIONS: RealmMethod = ["resolvedOptions", 0, ["RequireInternalSlot", "CreateDataPropertyOrThrow"]];
/** §11.3.4-§11.3.6, §15.3.4-§15.3.6: the formatters' members beyond `format`. */
const FORMAT_PARTS_AND_RANGES = ["formatToParts", "formatRange", "formatRangeToParts"];

export const INTL_NAMESPACE = "Intl" as const;
/** Every service constructor's `length` (§10.1.1, §11.1.1, §15.1.1). */
export const INTL_SERVICE_LENGTH = 0;
export const INTL_SERVICE_REQUIRES = ["OrdinaryCreateFromConstructor", "CanonicalizeLocaleList", "ResolveLocale"];
export const INTL_SERVICE_STATICS: readonly RealmMethod[] = [SUPPORTED_LOCALES_OF];

export const INTL_SERVICES: readonly IntlService[] = Object.freeze([
  { name: "Collator", methods: [RESOLVED_OPTIONS], bound: "compare", unmodelled: [] },
  { name: "NumberFormat", methods: [RESOLVED_OPTIONS], bound: "format", unmodelled: FORMAT_PARTS_AND_RANGES },
  { name: "DateTimeFormat", methods: [RESOLVED_OPTIONS], bound: "format", unmodelled: FORMAT_PARTS_AND_RANGES },
]);
export type IntlServiceName = IntlService["name"];
/**
 * §8.2, §8.3: every string key of %Intl% in the current ECMA-402. The realm models the services of
 * {@link INTL_SERVICES}; a read of another key aborts instead of answering `undefined`.
 */
export const INTL_KEYS: readonly string[] = [
  "getCanonicalLocales",
  "supportedValuesOf",
  "Collator",
  "DateTimeFormat",
  "DisplayNames",
  "DurationFormat",
  "ListFormat",
  "Locale",
  "NumberFormat",
  "PluralRules",
  "RelativeTimeFormat",
  "Segmenter",
];

/** A service's path under the global object, as the catalog's ids spell it: `Intl.Collator`. */
export const intlServicePath = (name: IntlServiceName): `Intl.${IntlServiceName}` => `${INTL_NAMESPACE}.${name}`;
/** The catalog id of %Intl%, with which every Intl row comes. */
export const INTL_ID = `%${INTL_NAMESPACE}%`;
/** The catalog id of the getter of a service's bound function (`get Intl.Collator.prototype.compare`). */
export const intlBoundGetterId = ({ name, bound }: IntlService): string =>
  `%get ${intlServicePath(name)}.prototype.${bound}%`;
