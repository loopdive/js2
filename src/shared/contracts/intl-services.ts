// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The %Intl% namespace object and its service constructors on the Prepared path (ECMA-402 §8-§11): Collator,
 * NumberFormat and DateTimeFormat, the services ECMA-402's first edition defines. The catalog's rows
 * (`native-realm-catalog.ts`) and the IR's algorithms read this one table.
 */

/** A prototype member: its name, `length` and the abstract operations it performs. */
type Member = readonly [name: string, length: number, requires: readonly string[]];

/** One service constructor: its name under %Intl%, its prototype's methods and the getter of its bound function. */
export interface IntlService {
  readonly name: "Collator" | "NumberFormat" | "DateTimeFormat";
  readonly methods: readonly Member[];
  /** §10.3.3, §11.3.3, §15.3.3: the accessor whose getter answers the instance's bound `compare` / `format`. */
  readonly bound: "compare" | "format";
}

const SUPPORTED_LOCALES_OF: Member = ["supportedLocalesOf", 1, ["CanonicalizeLocaleList", "SupportedLocales"]];
const RESOLVED_OPTIONS: Member = ["resolvedOptions", 0, ["RequireInternalSlot", "CreateDataPropertyOrThrow"]];

export const INTL_NAMESPACE = "Intl" as const;
/** Every service constructor's `length` (§10.1.1, §11.1.1, §15.1.1). */
export const INTL_SERVICE_LENGTH = 0;
export const INTL_SERVICE_REQUIRES = ["OrdinaryCreateFromConstructor", "CanonicalizeLocaleList", "ResolveLocale"];
export const INTL_SERVICE_STATICS: readonly Member[] = [SUPPORTED_LOCALES_OF];

export const INTL_SERVICES: readonly IntlService[] = Object.freeze([
  { name: "Collator", methods: [RESOLVED_OPTIONS], bound: "compare" },
  { name: "NumberFormat", methods: [RESOLVED_OPTIONS], bound: "format" },
  { name: "DateTimeFormat", methods: [RESOLVED_OPTIONS], bound: "format" },
]);
export type IntlServiceName = IntlService["name"];

/** A service's path under the global object, as the catalog's ids spell it: `Intl.Collator`. */
export const intlServicePath = (name: IntlServiceName): `Intl.${IntlServiceName}` => `${INTL_NAMESPACE}.${name}`;
/** The catalog id of %Intl%, with which every Intl row comes. */
export const INTL_ID = `%${INTL_NAMESPACE}%`;
/** The catalog id of the getter of a service's bound function (`get Intl.Collator.prototype.compare`). */
export const intlBoundGetterId = (name: IntlServiceName): string =>
  `%get ${intlServicePath(name)}.prototype.${INTL_SERVICES.find((service) => service.name === name)!.bound}%`;
/** Every service's bound-function getter, held with %Intl% (`familyIntrinsics` reaches the `%Intl.…%` rows). */
export const INTL_BOUND_GETTER_IDS: readonly string[] = INTL_SERVICES.map(({ name }) => intlBoundGetterId(name));
