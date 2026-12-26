// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8873) The library of the object Intl, `src/stdlib/intl` and `third_party/formatjs`. A program that names Intl gets it
 * with the constructors that its code can reach, and with English and the languages whose tags its strings spell. As for
 * every library, a name that is put together at run time (`globalThis["In" + "tl"]`, `lang + "-CH"`) names nothing.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { INTL_LOCALES, INTL_PARTS } from "../stdlib/generated/intl-library.js";
import { ts } from "../ts-api.js";
import type { RealmLibrarySupply } from "./realm-library-supply.js";

const INTL = "Intl";
/** The members of Intl that not every program with the library gets. */
export const INTL_MEMBERS: readonly string[] = [
  ...new Set(INTL_PARTS.flatMap(({ members }) => members.split(" "))),
].filter((name) => name !== "");

/** The names of single members. Any other name may give the object itself or ask it for its members (`hasOwnProperty`). */
const OWN_MEMBERS: ReadonlySet<string> = new Set(["getCanonicalLocales", ...INTL_MEMBERS]);
const onlyOwn = (names: readonly string[]) => (names.every((name) => OWN_MEMBERS.has(name)) ? names : INTL_MEMBERS);

/** What a program has of the library: members of Intl, and locales beside the default one. */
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

const moduleText = (needs: IntlNeeds): string => `${intlLibraryText(needs)}export {};\n`;

/** The library with every member of Intl and every language, as an ES Module. */
export const wholeIntlLibraryText = (): string =>
  moduleText({ members: new Set(INTL_MEMBERS), locales: new Set(INTL_OTHER_LOCALES) });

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

/** What the code of `sources` can reach. */
function reached(sources: readonly ts.SourceFile[]): IntlNeeds {
  const members = new Set<string>();
  const locales = new Set<string>();
  const addMembers = (names: readonly string[]): void => names.forEach((name) => members.add(name));
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === INTL) addMembers(membersOf(intlValue(node)));
    else if (ts.isStringLiteralLike(node) || (ts.isTemplateHead(node) && node.text.endsWith("-"))) {
      if (node.text === INTL) addMembers(INTL_MEMBERS);
      const locale = localeOfTag(node.text);
      if (locale !== undefined) locales.add(locale);
    }
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  return { members, locales };
}

/** The library for the program of `ast` and the texts of code that it runs. */
export function intlLibrary({ sourceFiles }: MultiTypedAST, dynamicCode: readonly ts.SourceFile[]): RealmLibrarySupply {
  return {
    library: { name: "intl", globals: [INTL], members: [] },
    kind: "source",
    get text() {
      const own = sourceFiles.filter((source) => !source.isDeclarationFile);
      return moduleText(reached([...own, ...dynamicCode]));
    },
  };
}
