// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8873) The library of the object Intl, `src/stdlib/intl` and `third_party/formatjs`. A program that names Intl gets it
 * with the constructors that its code can reach, one that calls `toLocaleString` and its kin with a locale gets those methods, and with English and the languages whose tags its strings spell. As for
 * every library, a name that is put together at run time (`globalThis["In" + "tl"]`, `lang + "-CH"`) names nothing.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { INTL_LOCALES, INTL_PARTS } from "../stdlib/generated/intl-library.js";
import { ts } from "../ts-api.js";
import type { SourceSupply } from "./realm-library-supply.js";

export const INTL = "Intl";
/** The members of Intl that not every program with the library gets. */
export const INTL_MEMBERS: readonly string[] = [
  ...new Set(INTL_PARTS.flatMap(({ members }) => members.split(" "))),
].filter((name) => name !== "" && !name.includes("."));

const TEMPORAL_PART = "Temporal.prototype";
/** What gives a program objects of Temporal. */
const TEMPORAL_NAMES: readonly string[] = ["Temporal", "toTemporalInstant"];
/** The methods of the language's own objects that take a locale, and the parts of the library that replace them. */
const LOCALE_METHODS: ReadonlyMap<string, readonly string[]> = new Map([
  ["toLocaleString", ["Number.prototype", "Array.prototype", "Date.prototype", TEMPORAL_PART]],
  ["toLocaleDateString", ["Date.prototype"]],
  ["toLocaleTimeString", ["Date.prototype"]],
  ["localeCompare", ["String.prototype.localeCompare"]],
  ["toLocaleLowerCase", ["String.prototype.case"]],
  ["toLocaleUpperCase", ["String.prototype.case"]],
]);
export const INTL_LOCALE_METHOD_PARTS: readonly string[] = [...new Set([...LOCALE_METHODS.values()].flat())];

/** The calendars beside the Gregorian, for DateTimeFormat and what formats a date with it. */
export const INTL_CALENDARS_PART = "DateTimeFormat.calendars";
const FORMATS_DATES: readonly string[] = ["DateTimeFormat", "Date.prototype", TEMPORAL_PART];
/** The method that lists them, an identifier of one, also inside a tag (`"en-u-ca-hebrew"`), and the language of Thailand, whose calendar is Buddhist. */
const NAMES_CALENDAR =
  /^supportedValuesOf$|\b(buddhist|chinese|coptic|dangi|ethioaa|ethiopic|hebrew|indian|islamic\w?|japanese|persian|roc)\b|^th\b/i;

/** The names of single members. Any other name may give the object itself or ask it for its members (`hasOwnProperty`). */
const OWN_MEMBERS: ReadonlySet<string> = new Set(["getCanonicalLocales", ...INTL_MEMBERS]);
const onlyOwn = (names: readonly string[]) => (names.every((name) => OWN_MEMBERS.has(name)) ? names : INTL_MEMBERS);

/** What a program has of the library: members of Intl and parts with locale methods, and locales beside the default one. */
interface IntlNeeds {
  readonly members: ReadonlySet<string>;
  readonly locales: ReadonlySet<string>;
}
const [DEFAULT_LOCALE, ...OTHER_LOCALES] = Object.keys(INTL_LOCALES);
export const INTL_OTHER_LOCALES: readonly string[] = OTHER_LOCALES;
const LOCALE_OF_TAG: ReadonlyMap<string, string> = new Map(
  Object.entries(INTL_LOCALES).flatMap(([locale, tags]) => tags.map((tag) => [tag.toLowerCase(), locale])),
);

/**
 * The locale whose data a type of Intl uses for `text`, if that is a tag or the beginning of one (`"de-u-nu-" + system`):
 * the longest beginning of it that is a tag here.
 */
function localeOfTag(text: string): string | undefined {
  if (!/^[a-z]{2}(-[a-z\d]{1,8})*-?$/i.test(text)) return undefined;
  const subtags = text.toLowerCase().split("-");
  while (subtags.length > 0) {
    const locale = LOCALE_OF_TAG.get(subtags.join("-"));
    if (locale !== undefined) return locale;
    subtags.pop();
  }
  return undefined;
}

/** The library with what `needs` says. */
export function intlLibraryText({ members, locales }: IntlNeeds): string {
  const parts = INTL_PARTS.filter(
    (part) =>
      (part.members === "" || part.members.split(" ").some((name) => members.has(name))) &&
      (part.locale === undefined || part.locale === DEFAULT_LOCALE || locales.has(part.locale)),
  );
  return `${parts.map(({ text }) => text).join("")}defineMember(globalThis, "${INTL}", intl);\n`;
}

/** What a program with more realms has besides, and the name under which the library reads the list of them. */
const REALMS_PART = "Intl.realms";
const REALMS = "__js2wasm_realms";

const moduleText = (needs: IntlNeeds): string => `${intlLibraryText(needs)}export {};\n`;

/** The library with every member of Intl, every method with a locale, calendar and language, as an ES Module. */
export const wholeIntlLibraryText = (): string =>
  moduleText({
    members: new Set([...INTL_MEMBERS, ...INTL_LOCALE_METHOD_PARTS, INTL_CALENDARS_PART]),
    locales: new Set(INTL_OTHER_LOCALES),
  });

/** All of it, for programs that are not known yet. */
export const INTL_LIBRARY: SourceSupply = {
  library: { name: "intl", globals: [INTL], members: [...LOCALE_METHODS.keys()] },
  kind: "source",
  get text() {
    return wholeIntlLibraryText();
  },
};

/** `Intl`, or the property of the global object by that name with the object in front of it. */
const intlValue = (node: ts.Identifier): ts.Node =>
  ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;

/** The members that the code around one `Intl` can reach: those it names, or all. */
function membersOf(value: ts.Node): readonly string[] {
  const { parent } = value;
  if (ts.isTypeOfExpression(parent) || ts.isQualifiedName(parent)) return [];
  if (ts.isPropertyAccessExpression(parent) && parent.expression === value) return onlyOwn([parent.name.text]);
  if (ts.isElementAccessExpression(parent) && ts.isStringLiteralLike(parent.argumentExpression))
    return onlyOwn([parent.argumentExpression.text]);
  if (ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)) {
    const names = parent.name.elements.map((element) => element.dotDotDotToken ?? element.propertyName ?? element.name);
    if (names.every(ts.isIdentifier)) return onlyOwn(names.map(({ text }) => text));
  }
  return INTL_MEMBERS;
}

/** `d.toLocaleString("de")`: a call that names a locale or options, which the language without Intl ignores. */
function passesLocale(name: ts.Identifier): boolean {
  const { parent } = name;
  if (!ts.isPropertyAccessExpression(parent) || parent.name !== name || !ts.isCallExpression(parent.parent))
    return false;
  const { expression, arguments: values } = parent.parent;
  const passed = name.text === "localeCompare" ? values.slice(1) : values;
  return expression === parent && passed.some((value) => !(ts.isIdentifier(value) && value.text === "undefined"));
}

/** The argument that names the locales of a call or `new` of a type of Intl, or of a method with a locale. */
function localeArgument(call: ts.CallExpression | ts.NewExpression): ts.Expression | undefined {
  const { expression, arguments: values } = call;
  if (!ts.isPropertyAccessExpression(expression)) return undefined;
  const { name, expression: object } = expression;
  const isType = ts.isIdentifier(object) && object.text === INTL && INTL_MEMBERS.includes(name.text);
  if (!isType && !LOCALE_METHODS.has(name.text)) return undefined;
  return values?.[name.text === "localeCompare" ? 1 : 0];
}

/** An argument with locales that Intl may lack the data for: `at` a tag it has none for, or one known only at run time. */
export interface MissingLanguage {
  readonly at: ts.Expression;
  readonly tag?: string;
}

/**
 * Where `sources` may ask Intl for a language that they do not get. ECMA-402 gives such a program the default locale
 * (LookupMatchingLocaleByPrefix), so it runs, in English. Of the places whose tag is known only at run time the first.
 */
export function missingLanguages(sources: readonly ts.SourceFile[]): readonly MissingLanguage[] {
  const found: MissingLanguage[] = [];
  const judge = (locales: ts.Expression): void => {
    const tags = ts.isArrayLiteralExpression(locales) ? [...locales.elements] : [locales];
    const [first] = tags;
    if (!first || (ts.isIdentifier(first) && first.text === "undefined")) return;
    // Of several tags the first with data is taken.
    if (tags.some((tag) => ts.isStringLiteralLike(tag) && localeOfTag(tag.text) !== undefined)) return;
    if (ts.isStringLiteralLike(first)) found.push({ at: first, tag: first.text });
    else if (found.every(({ tag }) => tag !== undefined)) found.push({ at: first });
  };
  const visit = (node: ts.Node): void => {
    const locales = ts.isCallExpression(node) || ts.isNewExpression(node) ? localeArgument(node) : undefined;
    if (locales) judge(locales);
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return found;
}

/** The locale methods that `sources` call with a locale. Such a program gets the library also without naming Intl. */
export function methodsWithLocale(sources: readonly ts.SourceFile[]): readonly string[] {
  const methods = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && LOCALE_METHODS.has(node.text) && passesLocale(node)) methods.add(node.text);
    ts.forEachChild(node, visit);
  };
  sources.filter(({ text }) => [...LOCALE_METHODS.keys()].some((name) => text.includes(name))).forEach(visit);
  return [...methods];
}

/** The one part that `n.toLocaleString` needs in TypeScript, where the type of `n` tells: Date alone is 270 KB. */
function partOfReceiver(checker: ts.TypeChecker, { parent }: ts.Node): readonly string[] | undefined {
  if (!ts.isPropertyAccessExpression(parent) || !/\.[cm]?tsx?$/.test(parent.getSourceFile().fileName)) return undefined;
  const type = checker.getTypeAtLocation(parent.expression);
  if ((type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike)) !== 0) return ["Number.prototype"];
  return type.symbol?.name === "Date" ? ["Date.prototype"] : undefined;
}

/** What the code of `sources` can reach. */
function reached(checker: ts.TypeChecker, sources: readonly ts.SourceFile[]): IntlNeeds {
  const members = new Set<string>();
  const locales = new Set<string>();
  // The parts of the methods that the code names, and of those that it calls with a locale.
  const named = new Set<string>();
  const called = new Set<string>();
  let hasTemporal = false;
  let namesCalendar = false;
  const visitName = (node: ts.Identifier | ts.StringLiteralLike): void => {
    hasTemporal ||= TEMPORAL_NAMES.includes(node.text);
    namesCalendar ||= NAMES_CALENDAR.test(node.text);
    const parts = LOCALE_METHODS.get(node.text);
    if (parts === undefined) return;
    const needed = (node.text === "toLocaleString" && partOfReceiver(checker, node)) || parts;
    for (const target of ts.isIdentifier(node) && passesLocale(node) ? [named, called] : [named])
      needed.forEach((part) => target.add(part));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) visitName(node);
    if (ts.isIdentifier(node) && node.text === INTL) membersOf(intlValue(node)).forEach((name) => members.add(name));
    else if (ts.isStringLiteralLike(node) || (ts.isTemplateHead(node) && node.text.endsWith("-"))) {
      if (node.text === INTL) INTL_MEMBERS.forEach((name) => members.add(name));
      const locale = localeOfTag(node.text);
      if (locale !== undefined) locales.add(locale);
    }
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  // Beside an object of Intl every method agrees with it, also where a call names no locale.
  (members.size > 0 ? named : called).forEach((part) => members.add(part));
  if (!hasTemporal) members.delete(TEMPORAL_PART);
  if (namesCalendar && FORMATS_DATES.some((part) => members.has(part))) members.add(INTL_CALENDARS_PART);
  return { members, locales };
}

/** The library for the program of `ast` and the texts of code that it runs. */
export function intlLibrary(
  { checker, sourceFiles }: MultiTypedAST,
  dynamicCode: readonly ts.SourceFile[],
): SourceSupply {
  const sources = [...sourceFiles.filter((source) => !source.isDeclarationFile), ...dynamicCode];
  return {
    library: { name: "intl", globals: [INTL], members: methodsWithLocale(sources) },
    kind: "source",
    get text() {
      return moduleText(reached(checker, sources));
    },
    inEveryRealm() {
      const { members, locales } = reached(checker, sources);
      return { parameter: REALMS, code: intlLibraryText({ members: new Set([...members, REALMS_PART]), locales }) };
    },
  };
}
