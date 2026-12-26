// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Writes the languages in data/ from the published packages: node import-locales.mjs <node_modules/@formatjs>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { packRules } from "./import-collation.mjs";
import { addCombinedFormats } from "./intl-datetimeformat/combined-formats.js";
import { packText } from "./pack-text.mjs";
import { bundledTable, calendarLocaleData, localeData } from "./published.mjs";

const [packages] = process.argv.slice(2);
const DATA = fileURLToPath(new URL("./data/", import.meta.url));

/** The locales of the library with the tags that name each of them beside its own and the one with its usual region. */
const LOCALES = {
  en: ["en-US"],
  ...Object.fromEntries(
    "ar ar-EG de en-GB en-IN es fr gv hi id it ja ko pl pt pt-PT ru sl th".split(" ").map((locale) => [locale, []]),
  ),
  sr: ["sr-RS", "sr-Cyrl", "sr-Cyrl-RS"],
  zh: ["zh-CN", "zh-Hans", "zh-Hans-CN"],
  "zh-Hant": ["zh-TW", "zh-Hant-TW", "zh-HK", "zh-Hant-HK"],
};
/** English is what every program gets, so its data is not packed: it is read without delay. */
const PLAIN = "en";
/** The collations that the library leaves out: the emoji take 80 KB, and no language sorts by the others unless asked. */
const LEFT_OUT = /emoji|unihan|zhuyin/;

const defaultContent = bundledTable(packages, "intl-datetimeformat", "defaultContent");
const timeSeparators = bundledTable(packages, "intl-durationformat", "TIME_SEPARATORS");
const collationLocales = bundledTable(packages, "intl-collator", "collationLocaleData");
const collationRules = bundledTable(packages, "intl-collator", "collationTailorings");

/** The calendars beside the Gregorian that have a package of their own. */
const CALENDARS =
  "buddhist chinese coptic dangi ethioaa ethiopic hebrew indian islamic-civil islamic-tbla islamic-umalqura japanese persian roc".split(
    " ",
  );

/** The languages whose dates are in another calendar unless a program asks for one; the packages have the Gregorian first for all. */
const USUAL_CALENDAR = { th: "buddhist" };

const languageOf = (locale) => locale.split("-")[0];
const published = (name, locale) => localeData(packages, name, locale);

/** The names of a time zone once, however many zones share them. */
function shareZoneNames({ timeZoneName, ...rest }) {
  const sets = [];
  const indices = new Map();
  const zones = {};
  for (const [zone, names] of Object.entries(timeZoneName)) {
    const text = JSON.stringify(names);
    if (!indices.has(text)) indices.set(text, sets.push(names) - 1);
    zones[zone] = indices.get(text);
  }
  return { ...rest, timeZoneName: zones, timeZoneNameSets: sets };
}

/** `formats` without those that `addCombinedFormats` adds. */
function withoutCombined(formats, templates) {
  const dates = new Set(templates.dates.map(([skeleton]) => skeleton));
  const times = new Set(templates.times.map(([skeleton]) => skeleton));
  const single = Object.fromEntries([...dates, ...times].map((skeleton) => [skeleton, formats[skeleton]]));
  const combined = addCombinedFormats(single, templates);
  const kept = Object.entries(formats).filter(([key]) => dates.has(key) || times.has(key) || !(key in combined));
  const result = Object.fromEntries(kept);
  if (JSON.stringify(addCombinedFormats({ ...result }, templates)) !== JSON.stringify(formats))
    throw new Error("the combined formats do not follow from the others");
  return result;
}

/** The names and patterns of the days and times of a locale. */
function dateTimeData(locale) {
  const { formats, ...data } = shareZoneNames(published("datetimeformat", locale));
  const templates = { iso8601: data.calendarData?.iso8601?.intervalFormatTemplates };
  const lean = Object.entries(formats).map(([calendar, all]) => [
    calendar,
    withoutCombined(all, templates[calendar] ?? data.intervalFormatTemplates),
  ]);
  const ca = [...new Set([USUAL_CALENDAR[locale] ?? data.ca[0], ...data.ca])];
  return { ...data, ca, formats: Object.fromEntries(lean), decimal: decimals(locale) };
}

/** The other calendars of a locale. Most of them have most fields in common, so a calendar has the numbers of its `values`. */
function calendarData(locale) {
  const values = [];
  const indices = new Map();
  const share = (value) => {
    const text = JSON.stringify(value);
    if (!indices.has(text)) indices.set(text, values.push(value) - 1);
    return indices.get(text);
  };
  const calendars = {};
  for (const calendar of CALENDARS) {
    const { data, formats } = calendarLocaleData(packages, calendar, locale);
    const fields = Object.entries({
      ...data,
      formats: withoutCombined(formats, data.intervalFormatTemplates),
    }).map(([name, value]) => [name, share(value)]);
    calendars[calendar] = Object.fromEntries(fields);
  }
  return { values, calendars };
}

/** The numbering systems of a locale and what it writes between hours and minutes, where that is no colon. */
function durationData(locale) {
  const { nu } = published("numberformat", locale);
  const { separator } = timeSeparators.localeData[locale] ?? {};
  return { nu, separator: { default: timeSeparators.default, ...separator } };
}

/** What a locale writes before the fraction of a second, by numbering system: `latn` and those that differ. */
function decimals(locale) {
  const { nu, symbols } = published("numberformat", locale).numbers;
  const latn = (symbols.latn ?? symbols[nu[0]]).decimal;
  const others = Object.entries(symbols).filter(([, { decimal }]) => decimal !== latn);
  return { latn, ...Object.fromEntries(others.map(([system, { decimal }]) => [system, decimal])) };
}

/** The rules of a collation, with those it takes over from another locale but the root. */
const completeRules = (locale, name) =>
  collationRules[locale][name].rules.flatMap((rule) => {
    const [, from, collation = "standard"] =
      rule[0] === "setting" && rule[1] === "import" ? /^(.*?)(?:-u-co-(.*))?$/.exec(rule[2]) : [];
    return from === undefined || from === "und" ? [rule] : completeRules(from, collation);
  });

/** What Collator offers for a locale, with the rules of the collations that every locale does not have. */
function collatorData(locale) {
  const { co, ...data } = collationLocales[locale] ?? collationLocales[languageOf(locale)] ?? collationLocales[PLAIN];
  const offered = co.filter((name) => name !== "default" && !LEFT_OUT.test(name));
  const source = collationRules[locale] ? locale : languageOf(locale);
  const own = Object.keys(collationRules[source] ?? {});
  const used = own.filter((name) => ["standard", "search", data.defaultCollation, ...offered].includes(name));
  const rules = Object.fromEntries(used.map((name) => [name, packRules(completeRules(source, name))]));
  return { co: [null, ...offered], ...data, ...(used.length > 0 ? { rules } : {}) };
}

/** A space before AM and PM, as the engines have it: programs did not expect the narrow one of CLDR. */
const withPlainSpaces = (value) => JSON.parse(JSON.stringify(value).replaceAll("\u202f", " "));

function write(path, text) {
  const file = join(DATA, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${text}\n`);
}

const tags = {};
for (const [locale, others] of Object.entries(LOCALES)) {
  const { fn, ...plurals } = published("pluralrules", locale === "pt-PT" ? locale : languageOf(locale));
  const records = {
    collator: collatorData(locale),
    datetimeformat: withPlainSpaces(dateTimeData(locale)),
    calendars: withPlainSpaces(calendarData(locale)),
    durationformat: durationData(locale),
    pluralrules: plurals,
  };
  for (const name of ["listformat", "relativetimeformat", "displaynames", "numberformat"])
    records[name] = published(name, locale);
  for (const [name, record] of Object.entries(records)) {
    const text = JSON.stringify(record);
    write(...(locale === PLAIN ? [`${locale}/${name}.json`, text] : [`${locale}/${name}.packed`, packText(text)]));
  }
  write(`${locale}/plural-rule.js`, `export const pluralRule = ${fn};`);
  const usual = locale === PLAIN ? [] : (defaultContent[locale] ?? []);
  tags[locale] = locale === PLAIN ? [...others, locale] : [...new Set([locale, ...usual, ...others])];
}
write("locales.json", JSON.stringify(tags));
