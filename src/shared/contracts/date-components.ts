// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * The fields of a time value the realm's `js.object.date-component` reads (ECMA-262 §21.4.1), by position: the first
 * seven in `Date.UTC`'s argument order (`DATE_UTC_DEFAULTS`), so a setter rebuilds a time from them.
 */
export const DATE_COMPONENTS = [
  "year",
  "month",
  "date",
  "hours",
  "minutes",
  "seconds",
  "milliseconds",
  "day",
  "timezoneOffset",
] as const;
export type DateComponent = (typeof DATE_COMPONENTS)[number];

/**
 * Date.prototype's getters of one component (§21.4.4), local and UTC alike (local time is UTC), and Annex B's
 * `getYear` (§B.2.3.1), whose year counts from {@link DATE_LEGACY_YEAR_BASE}.
 */
export const DATE_COMPONENT_GETTERS = {
  getFullYear: "year",
  getUTCFullYear: "year",
  getMonth: "month",
  getUTCMonth: "month",
  getDate: "date",
  getUTCDate: "date",
  getDay: "day",
  getUTCDay: "day",
  getHours: "hours",
  getUTCHours: "hours",
  getMinutes: "minutes",
  getUTCMinutes: "minutes",
  getSeconds: "seconds",
  getUTCSeconds: "seconds",
  getMilliseconds: "milliseconds",
  getUTCMilliseconds: "milliseconds",
  getTimezoneOffset: "timezoneOffset",
  getYear: "year",
} as const satisfies Record<string, DateComponent>;
export type DateComponentGetter = keyof typeof DATE_COMPONENT_GETTERS;
export const DATE_LEGACY_YEAR_BASE = 1900;

/** (#8297) Three-letter weekday names, index 0 = Sunday (§21.4.4.41.2, Table 63): the formats write them. */
export const DATE_WEEKDAY_ABBR = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
/** (#8297) Three-letter month names, index 0 = January (Table 64): the formats write them and the parser reads them. */
export const DATE_MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * Date.prototype's setters (§21.4.4.20 on), local and UTC alike: the component the first argument sets and how many
 * consecutive ones a call may set, which is the setter's `length`. In the realm catalog's row order.
 */
export const DATE_COMPONENT_SETTERS = {
  setDate: { first: "date", count: 1 },
  setMilliseconds: { first: "milliseconds", count: 1 },
  setUTCDate: { first: "date", count: 1 },
  setUTCMilliseconds: { first: "milliseconds", count: 1 },
  setMonth: { first: "month", count: 2 },
  setSeconds: { first: "seconds", count: 2 },
  setUTCMonth: { first: "month", count: 2 },
  setUTCSeconds: { first: "seconds", count: 2 },
  setFullYear: { first: "year", count: 3 },
  setMinutes: { first: "minutes", count: 3 },
  setUTCFullYear: { first: "year", count: 3 },
  setUTCMinutes: { first: "minutes", count: 3 },
  setHours: { first: "hours", count: 4 },
  setUTCHours: { first: "hours", count: 4 },
} as const satisfies Record<string, { readonly first: DateComponent; readonly count: number }>;
export type DateComponentSetter = keyof typeof DATE_COMPONENT_SETTERS;

/** Annex B's `setYear` (§B.2.3.2): `setFullYear` of a year alone, 0 to 99 counting from 1900. */
export const DATE_SET_YEAR = "setYear";

/** The ISO text of the time value (§21.4.4.36). */
export const DATE_TO_ISO_STRING = "toISOString";

/** (#9406) The texts of a part of the time value, and of all of it in UTC (§21.4.4.35, .42, .43), by position. */
export const DATE_PART_TEXTS = ["toDateString", "toTimeString", "toUTCString"] as const;
export type DatePartText = (typeof DATE_PART_TEXTS)[number];

/** (#9605) The texts in the conventions of en-US, whatever the arguments: a language
 * and options are the matter of the Intl library, whose methods replace these (§21.4.4.38 to .40). By position. */
export const DATE_LOCALE_TEXTS = ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const;
export type DateLocaleText = (typeof DATE_LOCALE_TEXTS)[number];

/** (#8903) §21.4.4.37: `toISOString` of any object whose primitive is no non-finite Number (`date-to-json.ts`). */
export const DATE_TO_JSON = "toJSON";

/** (#8297) ToDateString's method, which ToPrimitive of a Date calls (`valueOf` is a time method). */
export const DATE_TO_STRING_METHOD = "toString";

/** (#8297) The realm contracts the Date family serves. Kept here for the IR and the backend, as the buffer list is. */
export const DATE_CONTRACTS = Object.freeze([
  "js.object.create-date",
  "js.object.date-time",
  "js.object.set-date-time",
  "js.object.date-utc",
  "js.object.date-component",
  "js.object.date-iso-string",
  "js.object.date-to-string",
  "js.object.date-part-text",
  "js.object.date-locale-text",
  "js.object.date-parse",
] as const);
export type DateContract = (typeof DATE_CONTRACTS)[number];

/** The Date.prototype methods the Prepared path answers beyond the time value's own (`DATE_TIME_METHODS`). */
export const DATE_FIELD_METHODS = [
  ...(Object.keys(DATE_COMPONENT_GETTERS) as DateComponentGetter[]),
  DATE_SET_YEAR,
  DATE_TO_ISO_STRING,
  ...DATE_PART_TEXTS,
  ...DATE_LOCALE_TEXTS,
  ...(Object.keys(DATE_COMPONENT_SETTERS) as DateComponentSetter[]),
] as const;
export type DateFieldMethod = (typeof DATE_FIELD_METHODS)[number];

export const DATE_TIME_METHODS = ["getTime", "valueOf", "setTime"] as const;

/** Every Date.prototype method the realm models with an algorithm. */
export const DATE_METHODS = [...DATE_TIME_METHODS, DATE_TO_STRING_METHOD, ...DATE_FIELD_METHODS, DATE_TO_JSON] as const;
