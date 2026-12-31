// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9517 — what is usual where a locale is spoken: the answers of the methods `get…` of Intl.Locale.
import { append, sliceText } from "../shared/intrinsics.js";
import { indexOf } from "../shared/lists.js";
import { lookup, splitList } from "../shared/table.js";
import { toUppercase } from "./intrinsics.js";
import { likelySubtags } from "./likely-subtags.js";
import type { LocaleId } from "./locale-id.js";
import {
  CALENDARS,
  COLLATIONS,
  DIRECTIONS,
  HOUR_CYCLES,
  NUMBERING_SYSTEMS,
  REGION_TIME_ZONES,
  WEEKS,
} from "./locale-info-data.js";
import { fieldValue } from "./subtags.js";

const WORLD = "001";
/** The days of a week as keywords name them, from Monday on. */
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** The region of the keyword `key`, whose value is a region with a subdivision behind it, or the empty text. */
function keywordRegion({ keywords }: LocaleId, key: string): string {
  const value = fieldValue(keywords, key) ?? "";
  return toUppercase(sliceText(value, 0, value !== "" && value[0]! <= "9" ? 3 : 2));
}

/** The region whose customs count (RegionPreference). */
function usualRegion(id: LocaleId): string {
  return (
    keywordRegion(id, "rg") ||
    id.languageId.region ||
    keywordRegion(id, "sd") ||
    likelySubtags(id.languageId)?.region ||
    WORLD
  );
}

/** The value of the keyword `key` alone, where the locale has one. */
function chosen(id: LocaleId, key: string): string[] | undefined {
  const value = fieldValue(id.keywords, key);
  return value === undefined ? undefined : [value];
}

/** CalendarsOfLocale. */
export function calendarsOf(id: LocaleId): string[] {
  return chosen(id, "ca") ?? splitList(lookup(CALENDARS, usualRegion(id)) || lookup(CALENDARS, WORLD), " ");
}

/**
 * The entry of `table` for the longest tag that starts as the locale's (LookupMatchingLocaleByPrefix), or the empty text.
 * A tag stands for the one with its likely script: `pa-PK` for `pa-Arab-PK`, and `ar-Arab-BH` for `ar-BH`.
 */
function byPrefix(table: string, { languageId: { language, script, region } }: LocaleId): string {
  const usual = likelySubtags({ language, script: "", region })?.script ?? "";
  const written = `${language}-${script || usual}`;
  return (
    lookup(table, `${written}-${region}`) ||
    (script === "" || script === usual ? lookup(table, `${language}-${region}`) : "") ||
    lookup(table, written) ||
    lookup(table, language)
  );
}

/** CollationsOfLocale. */
export function collationsOf(id: LocaleId): string[] {
  return chosen(id, "co") ?? splitList(byPrefix(COLLATIONS, id) || lookup(COLLATIONS, "und"), " ");
}

/** HourCyclesOfLocale. */
export function hourCyclesOf(id: LocaleId): string[] {
  const region = usualRegion(id);
  const usual =
    lookup(HOUR_CYCLES, `${id.languageId.language}-${region}`) ||
    lookup(HOUR_CYCLES, region) ||
    lookup(HOUR_CYCLES, WORLD);
  return chosen(id, "hc") ?? [usual];
}

/** NumberingSystemsOfLocale. */
export function numberingSystemsOf(id: LocaleId): string[] {
  return chosen(id, "nu") ?? splitList(byPrefix(NUMBERING_SYSTEMS, id) || "latn", " ");
}

/** TimeZonesOfLocale: undefined for a tag without a region. */
export function timeZonesOf({ languageId: { region } }: LocaleId): string[] | undefined {
  return region === "" ? undefined : splitList(lookup(REGION_TIME_ZONES, region), " ");
}

/** TextDirectionOfLocale: undefined for a script whose direction CLDR does not know. */
export function textDirectionOf({ languageId }: LocaleId): string | undefined {
  return lookup(DIRECTIONS, languageId.script || likelySubtags(languageId)?.script || "") || undefined;
}

/** WeekInfoOfLocale, Monday being day 1. */
export function weekInfoOf(id: LocaleId): { firstDay: number; weekend: number[] } {
  const week = lookup(WEEKS, usualRegion(id)) || lookup(WEEKS, WORLD);
  const weekend: number[] = [];
  for (let index = 1; index < week.length; index++) append(weekend, +week[index]!);
  const chosenDay = indexOf(WEEKDAYS, fieldValue(id.keywords, "fw") ?? "") + 1;
  return { firstDay: chosenDay || +week[0]!, weekend };
}
