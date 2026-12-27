#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10096) Writes `assets/intl/generated/numbering-systems.json` from the package `cldr-numbers-full` of the Unicode CLDR:
 * `node scripts/import-intl-numbering-systems.mjs <folder of the unpacked package>`. A locale has its usual numbering
 * system and, behind it, its native one. A locale that says what the one without its last subtag says is left out.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const OUTPUT = fileURLToPath(new URL("../assets/intl/generated/numbering-systems.json", import.meta.url));
const FALLBACK = "latn";
const [folder] = process.argv.slice(2);
if (folder === undefined) throw new Error("name the folder of cldr-numbers-full");

const readJSON = (path) => JSON.parse(readFileSync(`${folder}/${path}`, "utf8"));
const { name, version } = readJSON("package.json");

function systemsOf(locale) {
  const { defaultNumberingSystem, otherNumberingSystems } = readJSON(`main/${locale}/numbers.json`).main[locale]
    .numbers;
  return [...new Set([defaultNumberingSystem, otherNumberingSystems.native])].join(" ");
}

const all = new Map(readdirSync(`${folder}/main`).map((locale) => [locale, systemsOf(locale)]));

/** What the longest known part before the last subtag of `locale` says. */
function inherited(locale) {
  const parent = locale.slice(0, Math.max(0, locale.lastIndexOf("-")));
  return parent === "" ? FALLBACK : (all.get(parent) ?? inherited(parent));
}

const systems = [...all].filter(([locale, value]) => value !== inherited(locale)).sort(([a], [b]) => (a < b ? -1 : 1));
writeFileSync(
  OUTPUT,
  `${JSON.stringify({ source: `${name}@${version}`, systems: Object.fromEntries(systems) }, null, 2)}\n`,
);
