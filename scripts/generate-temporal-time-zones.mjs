#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9527 — writes `src/stdlib/temporal/time-zone-data.ts`, the time zones of the `Temporal` library. The times are those of
 * `Intl.DateTimeFormat` (`third_party/formatjs/data`), the names of one zone those of the pinned CLDR. With `--check` it
 * only compares.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const readJSON = (name) => JSON.parse(readFileSync(path(name), "utf8"));
const OUTPUT = path("src/stdlib/temporal/time-zone-data.ts");
const { links, rows, rules } = readJSON("third_party/formatjs/data/time-zones.json");
const cldrZones = readJSON("assets/intl/pinned-input/unicode-timezone.json").keyword.u.tz;

/** The zones whose times other names share. */
const zoneOfTimes = (name) => links[name] ?? name;
const isKnown = (name) => name === "UTC" || name in links || name in rows;

/** A number of hours, or of seconds where that would not be exact. */
const hours = (seconds) => (seconds % 900 === 0 ? `${seconds / 3600}` : `${seconds}s`);

/** The rows of a zone as [start, offset], without a start for the first. */
function readRows(text) {
  const [kinds, packed] = text.split("|");
  const offsets = kinds.split(",").map((kind) => Number(kind.replace("*", "")));
  const numbers = packed.split(" ").map((digits) => Number.parseInt(digits, 36));
  let start = 0;
  return numbers.flatMap((kind, index) => {
    if (index % 2 === 1) return [];
    start += numbers[index + 1];
    return [[start, offsets[kind]]];
  });
}

/** The first offset, then for each change the hours since the one before and the new offset. */
function changesOf(zoneRows) {
  let [[last, offset]] = zoneRows;
  const texts = [hours(offset)];
  for (const [start, next] of zoneRows) {
    // A row for the name or for summer time alone changes no offset.
    if (next === offset) continue;
    texts.push(hours(start - last), hours(next));
    [last, offset] = [start, next];
  }
  return texts.join();
}

const clockChange = ({ month, week, weekday, seconds }) => [month, week, weekday, hours(seconds)];

function timesOf(zone) {
  if (zone === "UTC") return "0";
  const zoneRows = readRows(rows[zone]);
  const rule = rules[zone];
  if (rule === undefined) return changesOf(zoneRows);
  const [from] = zoneRows.at(-1);
  const offsets = [rule.standardOffset, rule.daylightOffset].map(hours);
  return `${changesOf(zoneRows)}|${[hours(from), ...offsets, ...clockChange(rule.start), ...clockChange(rule.end)]}`;
}

/** The entries of a table: the keys that share a value stand together. */
function table(entries) {
  const groups = Map.groupBy(entries, ([, value]) => value);
  return [...groups].map(([value, keys]) => `,${keys.map(([key]) => key).join()},=${value};`).join("");
}

/** The names of each zone, the primary one first. All names of UTC and GMT are one zone (ECMA-402). */
const names = Object.values(cldrZones).flatMap((zone) => {
  const aliases = (zone._alias ?? "").split(" ").filter(isKnown);
  if (aliases.length === 0) return [];
  const primary = zone._iana ?? aliases[0];
  return aliases.map((name) => [name, zoneOfTimes(primary) === "UTC" ? "UTC" : primary]);
});
const primaries = [...new Set(names.map(([, primary]) => primary))];

const text = `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9527 — the time zones of the IANA database. Written by scripts/generate-temporal-time-zones.mjs, do not edit.

/** The primary identifier of every name. */
export const TIME_ZONE_NAMES =
  "${table(names)}";

/** The times of every primary identifier, as ./named-time-zone.ts reads them. */
export const TIME_ZONE_TIMES =
  "${table(primaries.map((name) => [name, timesOf(zoneOfTimes(name))]))}";
`;

if (!process.argv.includes("--check")) writeFileSync(OUTPUT, text);
else if (readFileSync(OUTPUT, "utf8") !== text) {
  console.error(`${OUTPUT} is not what the generator writes: node scripts/generate-temporal-time-zones.mjs`);
  process.exit(1);
}
