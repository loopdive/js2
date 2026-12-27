#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8843 — writes the CLDR data of the `Intl` library from the pinned table of `generate-intl-locale-data.mjs`:
 * `src/stdlib/intl/locale-data.ts` for tags and `locale-info-data.ts` for what a region uses (#9517). With `--check` it
 * only compares.
 *
 * Every table is one text. Keys with the same value share a group: `,key,key,=value;` (`src/stdlib/shared/table.ts`).
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { TIME_ZONES } from "../src/stdlib/intl/supported-lists.ts";
import { formatjsSources } from "../third_party/formatjs/sources.mjs";
import { writeGenerated } from "./lib/generated-library.mjs";

const path = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const readJSON = (name) => JSON.parse(readFileSync(path(name), "utf8"));
const { localeAliases, likelySubtags, regions, scriptDirections, transformedExtension, unicodeExtension, source } =
  readJSON("assets/intl/generated/locale-data.json");

/** A value of a `u` or `t` field: only aliases of this form can stand in a tag. */
const FIELD_VALUE = /^[0-9a-z]{3,8}(-[0-9a-z]{3,8})*$/;
/**
 * A language with at most one more subtag, a variant or a region. The others hold an extended language, which no tag has.
 */
const LANGUAGE_KEY = /^([a-z]{2,3}|[a-z]{5,8})(-([A-Z]{2}|[0-9a-z]{5,8}))?$/;

/** The aliases of `table` as pairs whose value has no alias itself. */
function aliases(table) {
  const final = (value) => (table[value] === undefined ? value : final(table[value].replacement));
  return Object.entries(table).map(([key, { replacement }]) => [key, final(replacement)]);
}

const languageAliases = () => aliases(localeAliases.language).filter(([key]) => LANGUAGE_KEY.test(key));

/**
 * Scripts, regions and variants: a subtag of one kind never looks like one of another. No tag has a region of three
 * letters.
 */
const subtagAliases = () =>
  [localeAliases.script, localeAliases.region, localeAliases.variant]
    .flatMap(aliases)
    .filter(([key]) => !/^[A-Z]{3}$/.test(key));

/** A subdivision that became a region is that region followed by `zzzz`. Of several replacements the first counts. */
const subdivisionAliases = () =>
  aliases(localeAliases.subdivision).map(([key, value]) => {
    const first = value.split(" ")[0].toLowerCase();
    return [`sd-${key}`, first.length === 2 ? `${first}zzzz` : first];
  });

/** The aliases of the values of the field `key` of the extension `u` or `t`. */
function valueAliases([key, { typeAliases, types }]) {
  const preferred = Object.entries(types).flatMap(([name, { preferred }]) =>
    preferred === null ? [] : [[name, preferred]],
  );
  const direct = new Map([
    ...Object.entries(typeAliases).map(([alias, name]) => [alias.toLowerCase(), name]),
    ...preferred,
  ]);
  const final = (value) => (direct.has(value) && direct.get(value) !== value ? final(direct.get(value)) : value);
  return [...direct.keys()]
    .filter((alias) => FIELD_VALUE.test(alias) && final(alias) !== alias)
    .map((alias) => [`${key}-${alias}`, final(alias)]);
}

const fieldAliases = ({ keys }) => Object.entries(keys).flatMap(valueAliases);

/** The likely tag of `en`, without the language where it is that of the key: `-Latn-US`. */
const likelyTags = () =>
  Object.entries(likelySubtags).map(([key, value]) => {
    const [language] = key.split("-");
    return [key, value.startsWith(`${language}-`) ? value.slice(language.length) : value];
  });

/** Without the entries that say what the one for the whole world says. */
const unlikeWorld = (pairs, world) => pairs.filter(([key, value]) => key === "001" || value !== world);

/** The calendars of a region, by their names in tags. */
function calendars() {
  const { typeAliases } = unicodeExtension.keys.ca;
  const namesIn = (region) => regions.calendars[region].map((name) => typeAliases[name] ?? name).join(" ");
  return unlikeWorld(
    Object.keys(regions.calendars).map((region) => [region, namesIn(region)]),
    namesIn("001"),
  );
}

const HOUR_CYCLES = { h: "h12", H: "h23", K: "h11", k: "h24" };
const hourCycles = () =>
  Object.entries(regions.hourFormats)
    // An entry with a language counts also where it says what the world says: its region may say something else.
    .filter(([key, format]) => key === "001" || key.includes("-") || format !== regions.hourFormats["001"])
    .map(([key, format]) => [key, HOUR_CYCLES[format]]);

/** The first day of the week of a region, and behind it the days of the weekend. */
function weeks() {
  const { firstDay, weekendStart, weekendEnd } = regions;
  const week = (region) => {
    const of = (days) => days[region] ?? days["001"];
    const weekend = [1, 2, 3, 4, 5, 6, 7].filter((day) => day >= of(weekendStart) && day <= of(weekendEnd));
    return `${of(firstDay)}${weekend.join("")}`;
  };
  const known = [...new Set([firstDay, weekendStart, weekendEnd].flatMap(Object.keys))].sort();
  return unlikeWorld(
    known.map((region) => [region, week(region)]),
    week("001"),
  );
}

/** The time zones of a region. The key of a zone starts with its region, but for a few that name it. */
function timeZones() {
  const keyOf = new Map(
    Object.entries(unicodeExtension.keys.tz.types).flatMap(([key, { aliases }]) => aliases.map((name) => [name, key])),
  );
  const zones = new Map();
  for (const name of TIME_ZONES.split(",")) {
    const key = keyOf.get(name);
    if (key === undefined) throw new Error(`CLDR has no key for ${name}`);
    const { region = key.length === 5 ? key.slice(0, 2).toUpperCase() : "" } = unicodeExtension.keys.tz.types[key];
    if (region !== "") zones.set(region, [...(zones.get(region) ?? []), name]);
  }
  return [...zones]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([region, names]) => [region, names.join(" ")]);
}

/** The collations that Collator offers for each of its locales, without the usual one; `und` is any other locale. */
async function collations() {
  const locales = Object.entries(readJSON("third_party/formatjs/data/locales.json"));
  const { outputFiles } = await build({
    stdin: {
      contents: locales
        .map(([locale], index) => {
          const data = path(`third_party/formatjs/data/${locale}/collator`);
          const file = `#data/${locale}/collator.${existsSync(`${data}.json`) ? "json" : "packed"}`;
          return `import read${index} from '${file}'\nexport const collations${index} = read${index}().co.slice(1)`;
        })
        .join("\n"),
      resolveDir: path(""),
    },
    bundle: true,
    write: false,
    format: "esm",
    plugins: [formatjsSources],
  });
  const read = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
  return [
    ["und", "emoji eor"],
    ...locales.flatMap(([, tags], index) => tags.map((tag) => [tag, read[`collations${index}`].join(" ")])),
  ];
}

/** `pairs` as one text, the keys of the same value together. */
function grouped(pairs) {
  const groups = new Map();
  for (const [key, value] of pairs) {
    if (/[,=;]/.test(key + value)) throw new Error(`${key}: ${value} holds a separator`);
    groups.set(value, [...(groups.get(value) ?? []), key]);
  }
  return [...groups].map(([value, keys]) => `,${keys.join(",")},=${value};`).join("");
}

const table = (name, comment, pairs) => `/** ${comment} */
export const ${name} =
  ${JSON.stringify(grouped(pairs))};
`;

const generated = (tables) => `// Generated by scripts/generate-intl-stdlib-data.mjs. Do not edit.
//
// Data of the Unicode CLDR ${source.cldrJson.release}, under the Unicode License v3 (THIRD_PARTY_NOTICES.md). \`lookup\` of ./table.ts reads it.

${tables.join("\n")}`;

const tags = generated([
  table(
    "LANGUAGE_ALIASES",
    "A language, alone or with a region or a variant, and the subtags that replace them.",
    languageAliases(),
  ),
  table(
    "SUBTAG_ALIASES",
    "A script, region or variant and what replaces it. Of several regions the usual one is the first.",
    subtagAliases(),
  ),
  table(
    "FIELD_ALIASES",
    "The value of a field of the extensions `u` and `t`, behind its key, and the one that replaces it.",
    [...fieldAliases(unicodeExtension), ...subdivisionAliases(), ...fieldAliases(transformedExtension)],
  ),
  table(
    "LIKELY_SUBTAGS",
    "A tag and its likely language, script and region, without the language where it stays.",
    likelyTags(),
  ),
]);

const info = generated([
  table(
    "CALENDARS",
    "A region and its calendars, the usual one first. `001` is the world, here and below.",
    calendars(),
  ),
  table("HOUR_CYCLES", "A region, or a language and a region, and the usual hour cycle.", hourCycles()),
  table(
    "NUMBERING_SYSTEMS",
    "A locale and its numbering systems, the usual one first; `latn` where neither it nor a shorter tag of it stands here.",
    Object.entries(readJSON("assets/intl/generated/numbering-systems.json").systems),
  ),
  table("COLLATIONS", "A tag and the collations that Collator has for it, sorted.", await collations()),
  table("WEEKS", "A region, the first day of its week and the days of its weekend, Monday being 1.", weeks()),
  table("REGION_TIME_ZONES", "A region and its time zones, sorted.", timeZones()),
  table(
    "DIRECTIONS",
    "A script and the direction in which it is written.",
    Object.entries(scriptDirections).flatMap(([direction, scripts]) => scripts.map((script) => [script, direction])),
  ),
]);

await writeGenerated(
  [
    { path: path("src/stdlib/intl/locale-data.ts"), text: tags },
    { path: path("src/stdlib/intl/locale-info-data.ts"), text: info },
  ],
  "scripts/generate-intl-stdlib-data.mjs",
);
