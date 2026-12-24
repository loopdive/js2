// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — what a program sees of the Intl library: tags and what becomes of them, and the errors. Data and a few functions
// that read it, because each function in a program costs compile time. The answers are those of node 25 (CLDR 48) but for
// `variants`, which it lacks; the test compares.

/** A tag and its canonical form, or the name of the error. */
export const CANONICAL: readonly (readonly [tag: string, answer: string])[] = [
  // the form of each part
  ["EN-latn-us", "en-Latn-US"],
  ["de-1996-FONIPA", "de-1996-fonipa"],
  ["es-419", "es-419"],
  ["abcdefgh", "abcdefgh"],
  ["en-x-A-12345678", "en-x-a-12345678"],
  ["en-b-Two-a-one-u-kn-x-z", "en-a-one-b-two-u-kn-x-z"],
  // no tags
  ["", "RangeError"],
  ["x-private", "RangeError"],
  ["i-klingon", "RangeError"],
  ["abcd", "RangeError"],
  ["abcdefghi", "RangeError"],
  ["en_US", "RangeError"],
  ["en--US", "RangeError"],
  ["en-US-", "RangeError"],
  ["-en", "RangeError"],
  ["en ", "RangeError"],
  ["en-\u212A\u212A", "RangeError"],
  ["zh-min-nan", "RangeError"],
  ["en-GB-oed", "RangeError"],
  ["de-fonipa-FONIPA", "RangeError"],
  ["en-a-one-a-two", "RangeError"],
  ["en-u-kn-u-ca", "RangeError"],
  ["en-u", "RangeError"],
  ["en-t", "RangeError"],
  ["en-t-m0", "RangeError"],
  ["en-t-de-1996-1996", "RangeError"],
  ["en-a", "RangeError"],
  ["en-a-b", "RangeError"],
  ["en-x", "RangeError"],
  ["en-x-123456789", "RangeError"],
  ["en-u-0-ab", "RangeError"],
  // aliases of languages
  ["iw", "he"],
  ["deu-CH", "de-CH"],
  ["mo", "ro"],
  ["sh", "sr-Latn"],
  ["sh-Cyrl-RS", "sr-Cyrl-RS"],
  ["cnr", "sr-ME"],
  ["cnr-BA", "sr-BA"],
  ["sgn-US", "ase"],
  ["sgn-Latn-840", "ase-Latn"],
  ["art-lojban", "jbo"],
  ["zh-guoyu-fonipa", "zh-fonipa"],
  ["hy-arevela", "hy"],
  ["hy-arevmda-SU", "RangeError"],
  ["und-aaland", "und-AX"],
  // one alias after the other
  ["cmn-xiang", "hsn"],
  ["cmn-guoyu", "zh"],
  ["zho-hakka", "hak"],
  ["zh-guoyu-hakka", "hak"],
  ["aar-saaho-fonipa", "ssy-fonipa"],
  ["sgn-US-aaland", "ase-AX"],
  ["tnf-aaland", "fa-AF"],
  // of scripts, regions and variants
  ["en-Qaai", "en-Zinh"],
  ["en-UK", "en-GB"],
  ["en-840", "en-US"],
  ["ru-SU", "ru-RU"],
  ["hy-SU", "hy-AM"],
  ["und-Armn-810", "und-Armn-AM"],
  ["az-NT", "az-SA"],
  ["xx-SU", "xx-RU"],
  ["el-polytoni", "el-polyton"],
  ["ja-Latn-heploc", "ja-Latn-alalc97"],
  ["ja-Latn-hepburn-heploc", "ja-Latn-alalc97"],
  ["ja-heploc-alalc97", "ja-alalc97"],
  // the extension u
  ["en-u-Abc-abb-abc-nu-latn-ca-gregory", "en-u-abb-abc-ca-gregory-nu-latn"],
  ["en-u-ca-gregory-ca-buddhist", "en-u-ca-gregory"],
  ["en-u-ca-islamicc", "en-u-ca-islamic-civil"],
  ["en-u-ca-Ethiopic-Amete-Alem", "en-u-ca-ethioaa"],
  ["en-u-kn-true-kb-yes-kf-false", "en-u-kb-kf-false-kn"],
  ["en-u-ks-primary", "en-u-ks-level1"],
  ["en-u-ms-imperial", "en-u-ms-uksystem"],
  ["en-u-tz-cnckg", "en-u-tz-cnsha"],
  ["en-u-tz-eire", "en-u-tz-iedub"],
  ["en-u-rg-fra-sd-usas", "en-u-rg-frges-sd-aszzzz"],
  // the extension t
  ["DE-T-M0-DIN-K0-QWERTZ", "de-t-k0-qwertz-m0-din"],
  ["en-t-iw-Latn-UK-1996-m0-names-m0-true", "en-t-he-latn-gb-1996-m0-prprname-m0-true"],
  ["en-t-m0-tekie-alibekit", "en-t-m0-tekieali"],
  ["en-t-cmn-xiang", "en-t-hsn"],
  ["en-t-k0-abc", "en-t-k0-abc"],
];

/** The properties of a locale in the order of the answers below, behind its tag. */
export const PROPERTIES = [
  "baseName",
  "language",
  "script",
  "region",
  "variants",
  "calendar",
  "collation",
  "firstDayOfWeek",
  "hourCycle",
  "caseFirst",
  "numeric",
  "numberingSystem",
] as const;

/**
 * The arguments of `new Intl.Locale` as source, and the locale as a text: the tag, the tags of `maximize` and `minimize`, the
 * properties, with a hyphen for undefined. Or the name of the error.
 */
export const LOCALES: readonly (readonly [argumentsList: string, answer: string])[] = [
  ['["en"]', "en en-Latn-US en en en - - - - - - - - false -"],
  ['["zh-tw"]', "zh-TW zh-Hant-TW zh-TW zh-TW zh - TW - - - - - - false -"],
  [
    '["SR-ME-fonipa-u-attr-kn-t-it-x-y"]',
    "sr-ME-fonipa-t-it-u-attr-kn-x-y sr-Latn-ME-fonipa-t-it-u-attr-kn-x-y sr-ME-fonipa-t-it-u-attr-kn-x-y sr-ME-fonipa sr - ME fonipa - - - - - true -",
  ],
  ['["en-Shaw-GB"]', "en-Shaw-GB en-Shaw-GB en-Shaw en-Shaw-GB en Shaw GB - - - - - - false -"],
  ['["en-Latn-FR"]', "en-Latn-FR en-Latn-FR en-FR en-Latn-FR en Latn FR - - - - - - false -"],
  ['["und-Cyrl-RO"]', "und-Cyrl-RO bg-Cyrl-RO bg-RO und-Cyrl-RO und Cyrl RO - - - - - - false -"],
  ['["und-AQ"]', "und-AQ en-Latn-AQ en-AQ und-AQ und - AQ - - - - - - false -"],
  ['["xyz"]', "xyz xyz xyz xyz xyz - - - - - - - - false -"],
  [
    '["en-u-ca-gregory-co-phonebk-fw-mon-hc-h12-kf-upper-kn-false-nu-arab"]',
    "en-u-ca-gregory-co-phonebk-fw-mon-hc-h12-kf-upper-kn-false-nu-arab en-Latn-US-u-ca-gregory-co-phonebk-fw-mon-hc-h12-kf-upper-kn-false-nu-arab en-u-ca-gregory-co-phonebk-fw-mon-hc-h12-kf-upper-kn-false-nu-arab en en - - - gregory phonebk mon h12 upper false arab",
  ],
  ['["en-u-ca-kf-kn"]', "en-u-ca-kf-kn en-Latn-US-u-ca-kf-kn en-u-ca-kf-kn en en - - -  - - -  true -"],
  [
    '["en-u-kn-ca-gregory", { calendar: "islamicc", collation: "emoji", numeric: false, hourCycle: "h23", caseFirst: "false", numberingSystem: "Latn" }]',
    "en-u-ca-islamic-civil-co-emoji-hc-h23-kf-false-kn-false-nu-latn en-Latn-US-u-ca-islamic-civil-co-emoji-hc-h23-kf-false-kn-false-nu-latn en-u-ca-islamic-civil-co-emoji-hc-h23-kf-false-kn-false-nu-latn en en - - - islamic-civil emoji - h23 false false latn",
  ],
  [
    '["en-u-ca-gregory", { calendar: undefined, numeric: "", firstDayOfWeek: 7 }]',
    "en-u-ca-gregory-fw-sun-kn-false en-Latn-US-u-ca-gregory-fw-sun-kn-false en-u-ca-gregory-fw-sun-kn-false en en - - - gregory - sun - - false -",
  ],
  [
    '["en-u-fw-tue", { firstDayOfWeek: "1" }]',
    "en-u-fw-mon en-Latn-US-u-fw-mon en-u-fw-mon en en - - - - - mon - - false -",
  ],
  [
    '["de-Latn-DE-1996", { language: "iw", script: "hebr", region: "il", variants: "FONIPA-1994" }]',
    "he-Hebr-IL-1994-fonipa he-Hebr-IL-1994-fonipa he-1994-fonipa he-Hebr-IL-1994-fonipa he Hebr IL 1994-fonipa - - - - - false -",
  ],
  ['["en", { language: "sgn", region: "us" }]', "ase ase-Sgnw-US ase ase ase - - - - - - - - false -"],
  ['["en", { language: "cmn", variants: "xiang" }]', "hsn hsn-Hans-CN hsn hsn hsn - - - - - - - - false -"],
  ['[{ toString: function () { return "mo-md"; } }, 5]', "ro-MD ro-Latn-MD ro-MD ro-MD ro - MD - - - - - - false -"],
  ["[]", "TypeError"],
  ["[null]", "TypeError"],
  ["[7]", "TypeError"],
  ['["en", null]', "TypeError"],
  ['["x", null]', "TypeError"],
  ['["en", { language: "" }]', "RangeError"],
  ['["en", { language: "abcd" }]', "RangeError"],
  ['["en", { script: "lat" }]', "RangeError"],
  ['["en", { region: "usa" }]', "RangeError"],
  ['["en", { variants: "" }]', "RangeError"],
  ['["en", { variants: "fonipa-" }]', "RangeError"],
  ['["en", { variants: "fonipa-fonipa" }]', "RangeError"],
  ['["en", { calendar: "ab" }]', "RangeError"],
  ['["en", { calendar: "gregory-" }]', "RangeError"],
  ['["en", { collation: "a_b" }]', "RangeError"],
  ['["en", { firstDayOfWeek: "8" }]', "RangeError"],
  ['["en", { hourCycle: "h25" }]', "RangeError"],
  ['["en", { caseFirst: "" }]', "RangeError"],
  ['["en", { numberingSystem: "" }]', "RangeError"],
];

/** Calls that ask for more than a tag, and their answers. `x` is the namespace object. */
export const EXPRESSIONS: readonly (readonly [source: string, answer: string])[] = [
  ["x.getCanonicalLocales().length", "0"],
  ['x.getCanonicalLocales(["en-us", "de", "EN-US", new x.Locale("pt")])', "en-US,de,pt"],
  ['x.getCanonicalLocales(new x.Locale("iw"))', "he"],
  ['x.getCanonicalLocales({ length: 3, 1: "en", 2: { toString: function () { return "de"; } } })', "en,de"],
  ['x.getCanonicalLocales({ length: "1.9", 0: "en", 1: "de" })', "en"],
  ['x.getCanonicalLocales({ length: -1, 0: "en" }).length', "0"],
  ["x.getCanonicalLocales(5).length", "0"],
  ["x.getCanonicalLocales(null)", "TypeError"],
  ["x.getCanonicalLocales([5])", "TypeError"],
  ["x.getCanonicalLocales([undefined])", "TypeError"],
  ["x.getCanonicalLocales([Symbol()])", "TypeError"],
  ['x.supportedValuesOf("unit").length', "45"],
  ['x.supportedValuesOf("numberingSystem")[2]', "arab"],
  ['x.supportedValuesOf({ toString: function () { return "calendar"; } }).length > 1', "true"],
  ['x.supportedValuesOf("calendars")', "RangeError"],
  ["x.supportedValuesOf()", "RangeError"],
  ["x.Locale('en')", "TypeError"],
  ["applied(x.Locale.prototype.toString, {}, [])", "TypeError"],
  ["applied(x.Locale.prototype.maximize, x.Locale.prototype, [])", "TypeError"],
  ['new x.Locale(new x.Locale("en-u-kn"), { numeric: false })', "en-u-kn-false"],
  ['new (class extends x.Locale {})("en") instanceof x.Locale', "true"],
  ["applied(tag, x, []) + applied(tag, x.Locale.prototype, [])", "[object Intl][object Intl.Locale]"],
  ["Object.keys(x).length + Object.keys(x.Locale.prototype).length", "0"],
  [
    "[x.Locale.length, x.Locale.name, x.getCanonicalLocales.length, x.supportedValuesOf.name]",
    "1,Locale,1,supportedValuesOf",
  ],
];

/** The function `answers`, whose argument is the namespace object. It gives a line for each case of the
 * tables, and it does not need the built-ins that ./temporal-replaced-built-ins.ts replaces. */
export const ANSWERS_SCRIPT = `
var applied = Reflect.apply, tag = Object.prototype.toString, lines;
var canonical = ${JSON.stringify(CANONICAL.map(([tag]) => tag))};
var properties = ${JSON.stringify(PROPERTIES)};
var locales = [${LOCALES.map(([source]) => source).join(", ")}];
var expressions = [${EXPRESSIONS.map(([source]) => `function (x) { return ${source}; }`).join(", ")}];
function shown(value) { return value === undefined ? "-" : String(value); }
function described(locale) {
  var line = String(locale) + " " + locale.maximize() + " " + locale.minimize();
  for (var i = 0; i < properties.length; i++) line += " " + shown(locale[properties[i]]);
  return line;
}
function push(call, argument) {
  try { lines.push(String(call(argument))); } catch (error) { lines.push(error.name); }
}
function answers(x) {
  lines = [];
  var i, ofTag = function (tag) { return x.getCanonicalLocales(tag); };
  var ofLocale = function (list) { return described(new x.Locale(list[0], list[1])); };
  for (i = 0; i < canonical.length; i++) push(ofTag, canonical[i]);
  for (i = 0; i < locales.length; i++) push(ofLocale, locales[i]);
  for (i = 0; i < expressions.length; i++) push(expressions[i], x);
  return lines;
}`;

/** Every case and its answer. */
export const EXPECTED: Readonly<Record<string, string>> = Object.fromEntries([
  ...CANONICAL,
  ...LOCALES,
  ...EXPRESSIONS,
]);

/** The lines of a run under their cases. */
export function namedAnswers(lines: readonly string[]): Record<string, string | undefined> {
  return Object.fromEntries(Object.keys(EXPECTED).map((name, index) => [name, lines[index]]));
}
