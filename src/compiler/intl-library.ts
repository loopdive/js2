// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8873) The library of the object Intl, `src/stdlib/intl` and `third_party/formatjs`. A program that names Intl gets it
 * with the constructors that its code can reach.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { INTL_PARTS } from "../stdlib/generated/intl-library.js";
import { ts } from "../ts-api.js";
import type { RealmLibrarySupply } from "./realm-library-supply.js";

const INTL = "Intl";
/** The members of Intl that not every program with the library gets. */
export const INTL_MEMBERS: readonly string[] = [
  ...new Set(INTL_PARTS.flatMap(({ members }) => members.split(" "))),
].filter((name) => name !== "");

/** The library with `members` of Intl. */
export function intlLibraryText(members: ReadonlySet<string>): string {
  const parts = INTL_PARTS.filter(
    (part) => part.members === "" || part.members.split(" ").some((name) => members.has(name)),
  );
  return `${parts.map(({ text }) => text).join("")}defineMember(globalThis, "${INTL}", intl);\n`;
}

/** `Intl`, or the property of the global object by that name with the object in front of it. */
const intlValue = (node: ts.Identifier): ts.Node =>
  ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;

/** The members that the code around one `Intl` can reach: those it names, or all. */
function membersOf(value: ts.Node): readonly string[] {
  const { parent } = value;
  if (ts.isTypeOfExpression(parent) || ts.isQualifiedName(parent)) return [];
  if (ts.isPropertyAccessExpression(parent) && parent.expression === value) return [parent.name.text];
  if (ts.isElementAccessExpression(parent) && ts.isStringLiteralLike(parent.argumentExpression))
    return [parent.argumentExpression.text];
  if (ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)) {
    const names = parent.name.elements.map((element) => element.dotDotDotToken ?? element.propertyName ?? element.name);
    if (names.every(ts.isIdentifier)) return names.map(({ text }) => text);
  }
  return INTL_MEMBERS;
}

/** The members of Intl that the code of `sources` can reach. */
function reachedMembers(sources: readonly ts.SourceFile[]): ReadonlySet<string> {
  const reached = new Set<string>();
  const visit = (node: ts.Node): void => {
    const members =
      ts.isIdentifier(node) && node.text === INTL
        ? membersOf(intlValue(node))
        : ts.isStringLiteralLike(node) && node.text === INTL
          ? INTL_MEMBERS
          : [];
    for (const name of members) reached.add(name);
    ts.forEachChild(node, visit);
  };
  for (const source of sources) visit(source);
  return reached;
}

/** The library for the program of `ast` and the texts of code that it runs. */
export function intlLibrary({ sourceFiles }: MultiTypedAST, dynamicCodeTexts: readonly string[]): RealmLibrarySupply {
  return {
    library: { name: "intl", globals: [INTL], members: [] },
    kind: "source",
    get text() {
      const texts = dynamicCodeTexts.map((text) => ts.createSourceFile("code.js", text, ts.ScriptTarget.Latest, true));
      const own = sourceFiles.filter((source) => !source.isDeclarationFile);
      return `${intlLibraryText(reachedMembers([...own, ...texts]))}export {};\n`;
    },
  };
}
