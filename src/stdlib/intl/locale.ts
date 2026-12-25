// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — Intl.Locale.
import { toLowercase } from "../shared/ascii.js";
import { type PropertyBag, getOption, getStringOption } from "../shared/get-option.js";
import { createObject, rangeError, requireSlots, setSlots } from "../shared/intrinsics.js";
import { indexOf } from "../shared/lists.js";
import { toObject } from "./intrinsics.js";
import {
  type BaseSubtags,
  type LanguageId,
  canonicalLanguageId,
  isLanguage,
  isRegion,
  isScript,
  languageIdToString,
  takeVariants,
} from "./language-id.js";
import { likelySubtags, minimalSubtags } from "./likely-subtags.js";
import { toTag } from "./locale-list.js";
import { type LocaleId, canonicalKeywordValue, localeIdToString, parseLocaleId } from "./locale-id.js";
import {
  calendarsOf,
  collationsOf,
  hourCyclesOf,
  numberingSystemsOf,
  textDirectionOf,
  timeZonesOf,
  weekInfoOf,
} from "./locale-info.js";
import { type LocaleSlots, localeSlots } from "./slots.js";
import {
  type Field,
  fieldValue,
  insertField,
  isAtEnd,
  subtagCursor,
  takeRun,
  withFields,
  withoutHyphen,
} from "./subtags.js";

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** RequireInternalSlot(value, [[InitializedLocale]]). */
function requireLocale(value: object): LocaleSlots {
  return requireSlots(localeSlots, value, "Intl.Locale");
}

/** CoerceOptionsToObject. */
function toOptions(options: unknown): PropertyBag {
  return options === undefined ? createObject(null) : toObject(options);
}

/** The option `name` in lower case if it is a subtag of the kind, or `fallback` where it is absent. */
function readSubtag(
  options: PropertyBag,
  name: string,
  isOfKind: (subtag: string) => boolean,
  fallback: string,
): string {
  const value = getStringOption(options, name);
  if (value === undefined) return toLowercase(fallback);
  const subtag = toLowercase(value);
  if (!isOfKind(subtag)) throw rangeError(`${value} is not a valid ${name}`);
  return subtag;
}

function readVariants(options: PropertyBag, fallback: readonly Field[]): readonly Field[] {
  const value = getStringOption(options, "variants");
  if (value === undefined) return fallback;
  const cursor = subtagCursor(toLowercase(value));
  const variants = takeVariants(cursor);
  if (variants.length === 0 || !isAtEnd(cursor)) throw rangeError(`${value} is no list of variants`);
  return variants;
}

/** UpdateLanguageId. */
function updateLanguageId({ language, script, region, variants }: LanguageId, options: PropertyBag): LanguageId {
  return canonicalLanguageId(
    readSubtag(options, "language", isLanguage, language),
    readSubtag(options, "script", isScript, script),
    readSubtag(options, "region", isRegion, region),
    readVariants(options, variants),
  );
}

/** The option `name` if it has the form of a keyword's value, or undefined. */
function readKeywordValue(options: PropertyBag, name: string): string | undefined {
  const value = getStringOption(options, name);
  if (value === undefined) return undefined;
  const weekday = name === "firstDayOfWeek" && value.length === 1 ? indexOf("01234567", value) : -1;
  const keywordValue = toLowercase(weekday < 0 ? value : WEEKDAYS[weekday]!);
  const cursor = subtagCursor(keywordValue);
  if (takeRun(cursor, 3) === "" || !isAtEnd(cursor)) throw rangeError(`${value} is not a valid ${name}`);
  return keywordValue;
}

/** The option `numeric` as the value of a keyword, or undefined. */
function readNumeric({ numeric }: PropertyBag): string | undefined {
  return numeric === undefined ? undefined : `${!!numeric}`;
}

/** Of the options for keywords those that `options` has, in the order in which the specification reads them. */
function readKeywords(options: PropertyBag): readonly (readonly [key: string, value: string | undefined])[] {
  return [
    ["ca", readKeywordValue(options, "calendar")],
    ["co", readKeywordValue(options, "collation")],
    ["fw", readKeywordValue(options, "firstDayOfWeek")],
    ["hc", getOption(options, "hourCycle", ["h11", "h12", "h23", "h24"], undefined)],
    ["kf", getOption(options, "caseFirst", ["upper", "lower", "false"], undefined)],
    ["kn", readNumeric(options)],
    ["nu", readKeywordValue(options, "numberingSystem")],
  ];
}

/** `keywords` with the values that `options` has. */
function updateKeywords(keywords: readonly Field[], options: PropertyBag): readonly Field[] {
  const updated: Field[] = [];
  const own = readKeywords(options);
  for (let index = 0; index < own.length; index++) {
    const key = own[index]![0];
    const value = own[index]![1];
    if (value !== undefined) insertField(updated, key, canonicalKeywordValue(key, value));
  }
  for (let index = 0; index < keywords.length; index++) {
    const { key, value } = keywords[index]!;
    if (fieldValue(updated, key) === undefined) insertField(updated, key, value);
  }
  return updated;
}

/** The tag of `id` with `subtags` in front, or with its own where there are none. */
function tagWithSubtags(id: LocaleId, subtags: BaseSubtags | undefined): string {
  if (subtags === undefined) return localeIdToString(id);
  const { language, script, region } = subtags;
  return localeIdToString({
    languageId: { language, script, region, variants: id.languageId.variants },
    attributes: id.attributes,
    keywords: id.keywords,
    extensions: id.extensions,
    privateUse: id.privateUse,
  });
}

/** The value of a keyword of the locale `value`, or undefined. */
function keywordOf(value: object, key: string): string | undefined {
  return fieldValue(requireLocale(value).id.keywords, key);
}

/** An absent subtag or list of variants is the empty text here and undefined for the program. */
function toSubtag(subtag: string): string | undefined {
  return subtag === "" ? undefined : subtag;
}

/**
 * A class of the language: where `new.target` has no object as `prototype`, a new locale gets `Object.prototype` and not
 * `Intl.Locale.prototype`, as with the types of Temporal.
 */
export class Locale {
  constructor(tag: unknown, options: unknown = undefined) {
    // Before the syntax of the tag is checked, both arguments are converted.
    const text = toTag(tag);
    const resolved = toOptions(options);
    const { languageId, attributes, keywords, extensions, privateUse } = parseLocaleId(text);
    const id = {
      languageId: updateLanguageId(languageId, resolved),
      attributes,
      keywords: updateKeywords(keywords, resolved),
      extensions,
      privateUse,
    };
    setSlots(localeSlots, this, { id, tag: localeIdToString(id) });
  }

  maximize(): Locale {
    const { id } = requireLocale(this);
    return new Locale(tagWithSubtags(id, likelySubtags(id.languageId)));
  }

  minimize(): Locale {
    const { id } = requireLocale(this);
    return new Locale(tagWithSubtags(id, minimalSubtags(id.languageId)));
  }

  toString(): string {
    return requireLocale(this).tag;
  }

  get baseName(): string {
    return languageIdToString(requireLocale(this).id.languageId);
  }

  get calendar(): string | undefined {
    return keywordOf(this, "ca");
  }

  get caseFirst(): string | undefined {
    return keywordOf(this, "kf");
  }

  get collation(): string | undefined {
    return keywordOf(this, "co");
  }

  get firstDayOfWeek(): string | undefined {
    return keywordOf(this, "fw");
  }

  get hourCycle(): string | undefined {
    return keywordOf(this, "hc");
  }

  get numeric(): boolean {
    return keywordOf(this, "kn") === "";
  }

  get numberingSystem(): string | undefined {
    return keywordOf(this, "nu");
  }

  get language(): string {
    return requireLocale(this).id.languageId.language;
  }

  get script(): string | undefined {
    return toSubtag(requireLocale(this).id.languageId.script);
  }

  get region(): string | undefined {
    return toSubtag(requireLocale(this).id.languageId.region);
  }

  get variants(): string | undefined {
    return toSubtag(withoutHyphen(withFields("", requireLocale(this).id.languageId.variants)));
  }

  getCalendars(): string[] {
    return calendarsOf(requireLocale(this).id);
  }

  getCollations(): string[] {
    return collationsOf(requireLocale(this).id);
  }

  getHourCycles(): string[] {
    return hourCyclesOf(requireLocale(this).id);
  }

  getNumberingSystems(): string[] {
    return numberingSystemsOf(requireLocale(this).id);
  }

  getTextInfo(): { direction: string } {
    return { direction: textDirectionOf(requireLocale(this).id) };
  }

  getTimeZones(): string[] | undefined {
    return timeZonesOf(requireLocale(this).id);
  }

  getWeekInfo(): { firstDay: number; weekend: number[] } {
    return weekInfoOf(requireLocale(this).id);
  }
}
