// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Writes data/ from the published packages: node import-data.mjs <node_modules/@formatjs> <@formatjs_generated> [locale...]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createContext, runInContext } from "node:vm";
import { base36, packClasses, packDecompositions, packRoot, packRules } from "./import-collation.mjs";

const [packages, generated, ...named] = process.argv.slice(2);
const LOCALES = named.length > 0 ? named : ["en"];
const DATA = fileURLToPath(new URL("./data/", import.meta.url));

function write(path, text) {
  const file = join(DATA, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
}
const writeJSON = (path, value) => write(path, `${JSON.stringify(value)}\n`);

/** The argument with which a published data file registers itself. */
function registered(file) {
  const context = createContext({});
  runInContext(
    `var got; const take = (data) => { got = data; };
     globalThis.Intl = new Proxy({}, { has: () => true, get: () => ({ __addLocaleData: take, __addTZData: take }) });`,
    context,
  );
  runInContext(readFileSync(file, "utf8"), context);
  return context.got;
}
const localeData = (name, locale) => registered(join(packages, `intl-${name}/locale-data/${locale}.js`)).data;
const table = async (path, name) => (await import(pathToFileURL(join(generated, path)).href))[name ?? "default"];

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

const timeSeparators = await table("cldr.number/time-separators.js", "TIME_SEPARATORS");
/** The numbering systems of a locale and what it writes between hours and minutes, where that is no colon. */
function durationData(locale) {
  const { nu } = localeData("numberformat", locale);
  const { separator } = timeSeparators.localeData[locale] ?? {};
  return { nu, separator: { default: timeSeparators.default, ...separator } };
}

/** What a locale writes before the fraction of a second, by numbering system: `latn` and those that differ. */
function decimals(locale) {
  const { nu, symbols } = localeData("numberformat", locale).numbers;
  const latn = (symbols.latn ?? symbols[nu[0]]).decimal;
  const others = Object.entries(symbols).filter(([, { decimal }]) => decimal !== latn);
  return { latn, ...Object.fromEntries(others.map(([system, { decimal }]) => [system, decimal])) };
}

const collationRoot = await import(pathToFileURL(join(generated, "cldr.collation/root.js")).href);
const collationLocales = await table("cldr.collation/locale-data.js", "collationLocaleData");
const collationRules = await table("cldr.collation/tailoring.js", "collationTailorings");
/** The collations of `locale` that the library has: the ideographs and the emoji of the rest take 600 KB and 80 KB. */
const packCollations = (locale) =>
  Object.fromEntries(
    Object.entries(collationRules[locale] ?? {})
      .filter(([name]) => !/emoji|unihan|pinyin|stroke|zhuyin/.test(name))
      .map(([name, { rules }]) => [name, packRules(rules)]),
  );
function collatorData(locale) {
  const { co, ...data } = collationLocales[locale];
  return { co: [null, ...co.filter((name) => name !== "default" && name !== "emoji")], ...data };
}

writeJSON("collation-root.json", packRoot(collationRoot));
writeJSON("combining-classes.json", packClasses(collationRoot));
writeJSON("decompositions.json", packDecompositions(collationRoot));
writeJSON(
  "decimal-digit-zeros.json",
  collationRoot.decimalDigitZeros.toSorted((a, b) => a - b),
);
writeJSON("collation-rules.json", packCollations("root"));

for (const locale of LOCALES) {
  writeJSON(`${locale}/collator.json`, collatorData(locale));
  for (const name of ["listformat", "relativetimeformat", "displaynames", "numberformat"])
    writeJSON(`${locale}/${name}.json`, localeData(name, locale));
  // A space before AM and PM, as the engines have it: programs did not expect the narrow one of CLDR.
  const dates = JSON.stringify({
    ...shareZoneNames(localeData("datetimeformat", locale)),
    decimal: decimals(locale),
  }).replaceAll("\u202f", " ");
  write(`${locale}/datetimeformat.json`, `${dates}\n`);
  writeJSON(`${locale}/durationformat.json`, durationData(locale));
  const { fn, ...plurals } = localeData("pluralrules", locale);
  writeJSON(`${locale}/pluralrules.json`, plurals);
  write(`${locale}/plural-rule.js`, `export const pluralRule = ${fn};\n`);
}

/** The long lists of Intl.supportedValuesOf: the currencies with a name, and the zones with those of a fixed offset. */
async function writeSupportedLists() {
  const names = localeData("displaynames", "en").types.currency.long;
  const currencies = (await table("cldr.supported-values/currencies.js", "currencies")).filter((code) => names[code]);
  const zones = await table("cldr.supported-values/timezones.js", "timezones");
  const fixed = [...Array(26).keys()].map((index) => `Etc/GMT${index < 12 ? `+${index + 1}` : `-${index - 11}`}`);
  const text = `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8873) The long lists of Intl.supportedValuesOf: the values separated by commas. Written by
// third_party/formatjs/import-data.mjs, do not edit.
export const CURRENCIES =
  "${currencies.toSorted()}";
export const TIME_ZONES =
  "${[...zones, ...fixed].toSorted()}";
`;
  writeFileSync(new URL("../../src/stdlib/intl/supported-lists.ts", import.meta.url), text);
}
await writeSupportedLists();

const digits = await table("unicode/digit-mapping.js", "digitMapping");
writeJSON("digits.json", Object.fromEntries(Object.entries(digits).map(([system, list]) => [system, list.join("")])));
writeJSON("symbol-ranges.json", await table("unicode/regex.js", "SYMBOL_RANGES"));
writeJSON("hebrew-ranges.json", await table("unicode/regex.js", "HEBREW_SCRIPT_RANGES"));
const currencyDigits = await table("cldr.number/currency-digits.js", "currencyDigitsData");
writeJSON(
  "currency-digits.json",
  Object.fromEntries(Object.entries(currencyDigits).filter(([, count]) => count !== 2)),
);

// Time zones. The published rows name an abbreviation, which no formatter reads, and repeat what follows from the rule.
const zones = registered(join(packages, "intl-datetimeformat/add-all-tz.js"));
const offsets = zones.offsets.split("|").map((text) => Number.parseInt(text, 36));
const { TimeZoneOffset } = await timeZoneRules();

async function timeZoneRules() {
  const { build } = await import("esbuild");
  const { formatjsSources } = await import("./sources.mjs");
  const entryPoints = [fileURLToPath(new URL("ecma402-abstract/DateTimeFormat/TimeZoneOffset.js", import.meta.url))];
  const { outputFiles } = await build({
    entryPoints,
    bundle: true,
    write: false,
    format: "esm",
    plugins: [formatjsSources],
  });
  return import(`data:text/javascript,${encodeURIComponent(outputFiles[0].text)}`);
}

/** The rows [start, offset, whether it is summer time] of a zone up to the time from which `rule` holds. */
function rowsOf(texts, rule) {
  const rows = [];
  texts.forEach((text, index) => {
    const [start, , offset, isSummer] = text.split(",");
    const row = [start === "" ? -Infinity : Number.parseInt(start, 36), offsets[offset], isSummer === "1"];
    const last = rows.at(-1);
    // The last row stays, because the rule may not hold before it.
    const isNew =
      last === undefined || last[1] !== row[1] || last[2] !== row[2] || (rule && index === texts.length - 1);
    if (isNew) rows.push(row);
  });
  if (!rule) return rows;
  const says = ([, offset, isSummer], second) => {
    const [ruleOffset, ruleSummer] = TimeZoneOffset(second * 1000, Object.assign([[-Infinity]], { future: rule }));
    return ruleOffset === offset && ruleSummer === isSummer;
  };
  // A row that the rule contradicts goes on until it does not.
  const [start, ...kind] = rows.at(-1);
  if (start !== -Infinity) {
    let second = start + 1;
    while (!says([second, ...kind], second)) second += 900;
    if (second > start + 1) rows.push([second, ...kind]);
  }
  // The rule holds from the last row on, so that row goes where the rule already gives the times since the one before.
  while (rows.length > 2) {
    const [before, row] = rows.slice(-2);
    const seconds = [before[0] + 1, row[0] - 1];
    for (let second = before[0]; second < row[0]; second += 86400) seconds.push(second + 1);
    if (!says(row, row[0]) || !seconds.every((second) => second >= row[0] || says(before, second))) break;
    rows.pop();
  }
  return rows;
}

function packZone(rows) {
  const kinds = [];
  let last = 0;
  const texts = rows.map(([start, offset, isSummer], index) => {
    const kind = `${isSummer ? "*" : ""}${offset}`;
    if (!kinds.includes(kind)) kinds.push(kind);
    const elapsed = index === 0 ? 0 : start - last;
    last += elapsed;
    return base36([kinds.indexOf(kind), elapsed]);
  });
  return `${kinds.join()}|${texts.join(" ")}`;
}

const packedZones = {};
for (const text of zones.zones) {
  const [zone, ...rows] = text.split("|");
  packedZones[zone] = packZone(rowsOf(rows, zones.future[zone]));
}
const links = {};
for (const [zone, target] of Object.entries(await table("tz/links.js"))) {
  if (zone !== "UTC") links[zone] = /^Etc\/(UTC|GMT)$/.test(target) ? "UTC" : target;
}
links["Etc/UTC"] = links["Etc/GMT"] = "UTC";
// A zone with the times of another one is a link to it.
for (const zone of Object.keys(links)) delete packedZones[zone];
writeJSON("time-zones.json", { links, rows: packedZones, rules: zones.future });
