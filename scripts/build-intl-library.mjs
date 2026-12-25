// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8873) Writes `src/stdlib/generated/intl-library.ts`: the library that gives a program the object Intl, as JavaScript
// texts by the members of Intl that need them. It joins `src/stdlib/intl` with FormatJS, `third_party/formatjs`. `--check` only
// says whether the file is current; with INTL_SIZES=1 in the environment it prints the size of each part.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { writeGenerated } from "./lib/generated-library.mjs";
import { formatjsSources } from "../third_party/formatjs/sources.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUTPUT = `${ROOT}src/stdlib/generated/intl-library.ts`;
const LOCALES = { en: ["en-US", "en"] };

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

const localeImports = (data) => Object.keys(LOCALES).map((locale) => `import 'locale:${locale}/${data}'`);

const formatjsModule = (name) => `import {${name}} from '#packages/intl-${name.toLowerCase()}/index.js'
import {defineType} from './src/stdlib/intl/index.js'
${FORMATJS[name].flatMap(localeImports).join("\n")}
defineType('${name}', ${name})`;

/** The methods outside Intl that ECMA-402 defines by it, as `localeMethods` in src/compiler asks for them: module, data. */
const LOCALE_METHODS = {
  // With `/en` what a program needs that asks for English without options.
  "Number.toLocaleString/en": ["number-en"],
  "BigInt.toLocaleString/en": ["bigint-en"],
  "Date.toLocaleString/en": ["date-en"],
  "Number.toLocaleString": ["number", "numberformat"],
  "BigInt.toLocaleString": ["bigint", "numberformat"],
  "Date.toLocaleString": ["date", "datetimeformat"],
  "String.localeCompare": ["compare", "collator"],
  "String.toLocaleCase": ["case"],
  "Array.toLocaleString": ["array"],
  "TypedArray.toLocaleString": ["typed-array"],
};

/** The module for a type of `src/stdlib/intl`. */
const ownModule = (name) => `import {defineType} from './src/stdlib/intl/index.js'
import {${name}} from './src/stdlib/intl/${name.toLowerCase()}.js'
defineType('${name}', ${name})`;

/** The module of each part that only some programs need: Intl itself, a member of it or a method outside it. */
const MEMBERS = {
  Intl: `import {defineMember} from './src/stdlib/shared/define-member.js'
import {intl} from './src/stdlib/intl/index.js'
defineMember(globalThis, 'Intl', intl)`,
  supportedValuesOf: `import {defineMember} from './src/stdlib/shared/define-member.js'
import {intl} from './src/stdlib/intl/index.js'
import {supportedValuesOf} from './src/stdlib/intl/supported-values.js'
defineMember(intl, 'supportedValuesOf', supportedValuesOf)`,
  Locale: ownModule("Locale"),
  Segmenter: ownModule("Segmenter"),
  ...Object.fromEntries(Object.keys(FORMATJS).map((name) => [name, formatjsModule(name)])),
  ...Object.fromEntries(
    Object.entries(LOCALE_METHODS).map(([name, [module, ...data]]) => [
      name,
      [`import '#packages/locale-methods/${module}.js'`, ...data.flatMap(localeImports)].join("\n"),
    ]),
  ),
};

/** What stands around the parsed data of a locale. */
const LOCALE_RECORDS = {
  pluralrules: ["{...read(), fn: pluralRule}", "import {pluralRule} from '#data/$/plural-rule.js'"],
  numberformat: ["{...read(), pluralRule}", "import {pluralRule} from '#data/$/plural-rule.js'"],
  collator: ["read()", "import '#packages/intl-collator/root-rules.js'"],
  datetimeformat: [
    "prepareLocaleData(read())",
    "import {prepareLocaleData} from '#packages/intl-datetimeformat/locale-data.js'",
  ],
};

function localeModule(locale, name) {
  const [record, imported] = LOCALE_RECORDS[name] ?? ["read()", ""];
  return `import {locales} from '#packages/intl-${name}/locales.js'
import read from '#data/${locale}/${name}.json'
${imported.replace("$", locale)}
locales.add(${JSON.stringify(LOCALES[locale])}, () => (${record}))`;
}

/** The modules that have no file: the root, one for each member and one for each locale of an object. */
const virtualModules = {
  name: "virtual",
  setup(builder) {
    builder.onResolve({ filter: /^(root|member|locale):/ }, ({ path }) => ({ path, namespace: "virtual" }));
    builder.onLoad({ filter: /.*/, namespace: "virtual" }, ({ path }) => {
      const [kind, rest] = path.split(":");
      const contents = {
        root: () =>
          Object.keys(MEMBERS)
            .map((name) => `import 'member:${name}'`)
            .join("\n"),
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
  return needing;
}

/** The modules in the order in which they run, each run of modules that the same members need as one part. */
function splitParts(text) {
  const needing = membersByModule();
  const parts = [];
  for (const [, module, code] of text.matchAll(/^\/\/ (\S+)\n([\s\S]*?)(?=^\/\/ \S+\n|(?![\s\S]))/gm)) {
    if (!needing.has(module)) throw new Error(`no member needs ${module}`);
    const members = needing.get(module).join(" ");
    const last = parts.at(-1);
    if (last?.members === members) last.text += code;
    else parts.push({ members, text: code });
  }
  return parts;
}

const parts = splitParts(outputFiles[0].text);
if (process.env.INTL_SIZES) for (const { members, text } of parts) console.log(text.length, members);
const constant = `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Generated by scripts/build-intl-library.mjs from src/stdlib/intl and third_party/formatjs (MIT License, Copyright (c)
// FormatJS). Do not edit.
/** The parts of the library in the order in which they run, each with the names of what needs it. */
export const INTL_PARTS: readonly { readonly members: string; readonly text: string }[] = ${JSON.stringify(parts)};
`;
await writeGenerated([{ path: OUTPUT, text: constant }], "scripts/build-intl-library.mjs");
