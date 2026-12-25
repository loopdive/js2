// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8873) The library of the object Intl, `src/stdlib/intl` and `third_party/formatjs`. A program that names Intl gets it
 * with the constructors that its code can reach. As for every library, a name that is put together at run time
 * (`globalThis["In" + "tl"]`) names nothing. A program that names no Intl can need it for `toLocaleString` and its like.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { INTL_PARTS } from "../stdlib/generated/intl-library.js";
import { ts } from "../ts-api.js";
import type { RealmLibrary } from "../ir/realm-library/demand.js";
import { ENGLISH, localeMethods } from "./locale-methods.js";
import type { SourceSupply } from "./realm-library-supply.js";

const INTL = "Intl";
/** What a program can need of the library: Intl, its members, and the methods outside it (`Number.toLocaleString`). */
const PART_NAMES: readonly string[] = [...new Set(INTL_PARTS.flatMap(({ members }) => members.split(" ")))];
/** The members of Intl that not every program with Intl gets. */
export const INTL_MEMBERS: readonly string[] = PART_NAMES.filter((name) => name !== INTL && !name.includes("."));
/** The names of the parts for every program, without those that only do for English. */
export const WHOLE_LIBRARY: readonly string[] = PART_NAMES.filter((name) => !name.endsWith(ENGLISH));

/** The names of single members. Any other name may give the object itself or ask it for its members (`hasOwnProperty`). */
const OWN_MEMBERS: ReadonlySet<string> = new Set(["getCanonicalLocales", ...INTL_MEMBERS]);
const onlyOwn = (names: readonly string[]) => (names.every((name) => OWN_MEMBERS.has(name)) ? names : INTL_MEMBERS);

/** The library with the parts for `names`. */
export const intlLibraryText = (names: ReadonlySet<string>): string =>
  INTL_PARTS.filter(({ members }) => members.split(" ").some((name) => names.has(name)))
    .map(({ text }) => text)
    .join("");

/** The library with Intl and everything in it, as an ES Module. */
export const wholeIntlLibraryText = (): string => `${intlLibraryText(new Set(WHOLE_LIBRARY))}export {};\n`;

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

/** Intl and the members of it that the code of `sources` can reach, or nothing where it does not name Intl. */
function reachedMembers(sources: readonly ts.SourceFile[]): ReadonlySet<string> {
  const reached = new Set<string>();
  const visit = (node: ts.Node): void => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === INTL) {
      reached.add(INTL);
      for (const name of ts.isIdentifier(node) ? membersOf(intlValue(node)) : INTL_MEMBERS) reached.add(name);
    }
    ts.forEachChild(node, visit);
  };
  for (const source of sources) visit(source);
  return reached;
}

export interface IntlLibrary {
  readonly supply: SourceSupply;
  /** Whether the program needs `library` for methods outside Intl, even if it does not name Intl. */
  readonly isNeeded: (library: RealmLibrary) => boolean;
}

/** The library for the program of `ast` and the texts of code that it runs. */
export function intlLibrary(ast: MultiTypedAST, dynamicCode: readonly ts.SourceFile[]): IntlLibrary {
  const methods = localeMethods(ast, dynamicCode);
  return {
    supply: {
      library: { name: "intl", globals: [INTL], members: [] },
      kind: "source",
      get text() {
        const own = ast.sourceFiles.filter((source) => !source.isDeclarationFile);
        const names = new Set([...reachedMembers([...own, ...dynamicCode]), ...methods]);
        return `${intlLibraryText(names)}export {};\n`;
      },
    },
    isNeeded: ({ globals }) => methods.size > 0 && globals.includes(INTL),
  };
}
