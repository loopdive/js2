// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8873) Writes `src/stdlib/generated/intl-library.ts`: the library that gives a program the object Intl, as JavaScript
// texts by the members of Intl that need them. It joins `src/stdlib/intl` with FormatJS, `third_party/formatjs`. `--check` only
// says whether the file is current; with INTL_SIZES=1 in the environment it prints the size of each part.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { writeGenerated } from "./lib/generated-library.mjs";
import { formatjsSources } from "../third_party/formatjs/sources.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUTPUT = `${ROOT}src/stdlib/generated/intl-library.ts`;
const DATA = `${ROOT}third_party/formatjs/data`;
/** The locales that FormatJS has data for here, each with its tags. English is first, so it is the default. */
const LOCALES = JSON.parse(readFileSync(`${DATA}/locales.json`, "utf8"));

/** The constructors that FormatJS has, and the modules that fill the data of their locales. */
const FORMATJS = {
  PluralRules: ["pluralrules"],
  NumberFormat: ["numberformat"],
  ListFormat: ["listformat"],
  RelativeTimeFormat: ["relativetimeformat", "numberformat", "pluralrules"],
  DisplayNames: ["displaynames"],
  DateTimeFormat: ["datetimeformat"],
  DurationFormat: ["durationformat", "numberformat", "listformat"],
  Collator: ["collator"],
};

/**
 * The methods of the language's own objects that take a locale, by the names that the parts have for them: the module of
 * `locale-methods` and the data. A name has a dot, which no member of Intl has.
 */
const LOCALE_METHODS = {
  "Number.prototype": ["number", ["numberformat"]],
  "Array.prototype": ["list", []],
  "Date.prototype": ["date", ["datetimeformat"]],
  "Temporal.prototype": ["temporal", ["datetimeformat", "durationformat", "numberformat", "listformat"]],
  "String.prototype.localeCompare": ["compare", ["collator"]],
  "String.prototype.case": ["case", []],
};

const localeImports = (data) =>
  data.flatMap((name) => Object.keys(LOCALES).map((locale) => `import 'locale:${locale}/${name}'`)).join("\n");

const formatjsModule = (name) => `import {${name}} from '#packages/intl-${name.toLowerCase()}/index.js'
import {defineType} from './src/stdlib/intl/index.js'
${localeImports(FORMATJS[name])}
defineType('${name}', ${name})`;

const methodsModule = ([module, data]) => `${localeImports(data)}
import '#packages/locale-methods/${module}.js'`;

/** The module for a type of `src/stdlib/intl`. */
const ownModule = (name) => `import {defineType} from './src/stdlib/intl/index.js'
import {${name}} from './src/stdlib/intl/${name.toLowerCase()}.js'
defineType('${name}', ${name})`;

/** The module that adds each member to Intl, or each group of methods to other objects, which only some programs need. */
const MEMBERS = {
  supportedValuesOf: `import {defineMember} from './src/stdlib/shared/define-member.js'
import {intl} from './src/stdlib/intl/index.js'
import {supportedValuesOf} from './src/stdlib/intl/supported-values.js'
defineMember(intl, 'supportedValuesOf', supportedValuesOf)`,
  Locale: ownModule("Locale"),
  Segmenter: ownModule("Segmenter"),
  ...Object.fromEntries(Object.keys(FORMATJS).map((name) => [name, formatjsModule(name)])),
  "DateTimeFormat.calendars": `${localeImports(["calendars"])}
import '#packages/intl-datetimeformat/calendar-dates.js'`,
  ...Object.fromEntries(Object.entries(LOCALE_METHODS).map(([name, entry]) => [name, methodsModule(entry)])),
  // The last, because it reads the types that the others define.
  "Intl.realms": `import './src/stdlib/intl/other-realms.js'`,
};

/** What stands around the parsed data of a locale. */
const LOCALE_RECORDS = {
  pluralrules: ["{...read(), fn: pluralRule}", "import {pluralRule} from '#data/$/plural-rule.js'"],
  numberformat: ["{...read(), pluralRule}", "import {pluralRule} from '#data/$/plural-rule.js'"],
  collator: [
    "takeRules(tags, read())",
    "import '#packages/intl-collator/root-rules.js'\nimport {takeRules} from '#packages/intl-collator/tailoring.js'",
  ],
  datetimeformat: [
    "prepareLocaleData(tags[0], read())",
    "import {prepareLocaleData} from '#packages/intl-datetimeformat/locale-data.js'",
  ],
};

const dataFile = (locale, name) =>
  `${locale}/${name}.${existsSync(`${DATA}/${locale}/${name}.json`) ? "json" : "packed"}`;

function localeModule(locale, name) {
  const file = dataFile(locale, name);
  // The calendars belong to the locales of DateTimeFormat.
  if (name === "calendars")
    return `import {calendarRecords, unshareCalendars} from '#packages/intl-datetimeformat/calendar-records.js'
import read from '#data/${file}'
calendarRecords['${LOCALES[locale][0]}'] = () => unshareCalendars(read())`;
  const [record, imported] = LOCALE_RECORDS[name] ?? ["read()", ""];
  return `import {locales} from '#packages/intl-${name}/locales.js'
import read from '#data/${file}'
${imported.replace("$", locale)}
const tags = ${JSON.stringify(LOCALES[locale])}
locales.add(tags, () => (${record}))`;
}

/** The modules that have no file: the root, one for each member and one for each locale of an object. */
const virtualModules = {
  name: "virtual",
  setup(builder) {
    builder.onResolve({ filter: /^(root|member|locale):/ }, ({ path }) => ({ path, namespace: "virtual" }));
    builder.onLoad({ filter: /.*/, namespace: "virtual" }, ({ path }) => {
      const [kind, rest] = path.split(":");
      const root = ["./src/stdlib/intl/index.js", ...Object.keys(MEMBERS).map((name) => `member:${name}`)];
      const contents = {
        root: () => root.map((module) => `import '${module}'`).join("\n"),
        member: () => MEMBERS[rest],
        locale: () => localeModule(...rest.split("/")),
      };
      return { contents: contents[kind](), resolveDir: ROOT };
    });
  },
};

const { outputFiles, metafile } = await build({
  entryPoints: ["root:"],
  absWorkingDir: ROOT,
  bundle: true,
  write: false,
  metafile: true,
  format: "esm",
  target: "esnext",
  charset: "utf8",
  legalComments: "none",
  outdir: "out",
  plugins: [virtualModules, formatjsSources],
});

/** The members that need each module: those from whose module it can be reached. */
function membersByModule() {
  const needing = new Map();
  for (const name of Object.keys(MEMBERS)) {
    const pending = [`virtual:member:${name}`];
    const seen = new Set(pending);
    for (const module of pending) {
      needing.set(module, [...(needing.get(module) ?? []), name]);
      for (const { path } of metafile.inputs[module].imports) {
        if (!seen.has(path)) pending.push(path);
        seen.add(path);
      }
    }
  }
  const base = ["src/stdlib/intl/index.ts"];
  for (const module of base) {
    needing.set(module, []);
    for (const { path } of metafile.inputs[module].imports) if (!base.includes(path)) base.push(path);
  }
  return needing;
}

/** The locale whose data a module is, or undefined. */
const localeOf = (module) => /^(?:virtual:locale:|third_party\/formatjs\/data\/)([\w-]+)\//.exec(module)?.[1];

/** The modules in the order in which they run, each run of modules that the same programs need as one part. */
function splitParts(text) {
  const needing = membersByModule();
  const parts = [];
  for (const [, module, code] of text.matchAll(/^\/\/ (\S+)\n([\s\S]*?)(?=^\/\/ \S+\n|(?![\s\S]))/gm)) {
    if (!needing.has(module)) throw new Error(`no member needs ${module}`);
    const members = needing.get(module).join(" ");
    const locale = localeOf(module);
    const last = parts.at(-1);
    if (last?.members === members && last.locale === locale) last.text += code;
    else parts.push({ members, locale, text: code });
  }
  return parts;
}

const parts = splitParts(outputFiles[0].text);
if (process.env.INTL_SIZES)
  for (const { members, locale, text } of parts) console.log(text.length, members || "(always)", locale ?? "");
const constant = `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Generated by scripts/build-intl-library.mjs from src/stdlib/intl and third_party/formatjs (MIT License, Copyright (c)
// FormatJS). Do not edit.
export interface IntlPart {
  /** The members of Intl and, with a dot, the methods of other objects that need the part; no name: all do. */
  readonly members: string;
  /** The locale whose data the part is, if it is one's. */
  readonly locale?: string;
  readonly text: string;
}
/** The parts of the library in the order in which they run. */
export const INTL_PARTS: readonly IntlPart[] = ${JSON.stringify(parts)};
/** The tags of each locale; the first locale is the default. */
export const INTL_LOCALES: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(LOCALES)};
`;
await writeGenerated([{ path: OUTPUT, text: constant }], "scripts/build-intl-library.mjs");
