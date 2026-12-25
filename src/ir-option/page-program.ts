// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9168) Finds what a program uses of its page, and joins the page library to it. */
import { isDomDeclaration, type MultiTypedAST } from "../checker/index.js";
import { CALL_BACK } from "../shared/contracts/page-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { ts } from "../ts-api.js";
import type { JavaScriptProgram } from "./javascript-program.js";
import { isGuarded, valueSymbol } from "./name-reads.js";
import { type MemberKind, PAGE_NAMES, pageLibrary } from "./page-library.js";

const LIBRARY = `${VALUE_BRIDGE_PREFIX}page.js`;

/** The names a program gets from its page. */
export const PAGE_GLOBALS: ReadonlySet<string> = new Set(["document"]);

export interface PageUse {
  /** The files that read `document`. */
  readonly files: ReadonlySet<string>;
  /** The names the program uses that objects of a page have. */
  readonly members: ReadonlyMap<string, MemberKind>;
}

const kindOf = (declaration: ts.Node): MemberKind => (ts.isMethodSignature(declaration) ? "method" : "property");

const isAmbient = (declaration: ts.Declaration): boolean =>
  (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) !== 0;

/** Every member of the page's interfaces, by name. */
function pageMembers(library: ts.SourceFile): Map<string, MemberKind> {
  const interfaces = library.statements.filter(ts.isInterfaceDeclaration).filter(isDomDeclaration);
  const kinds = new Map<string, MemberKind>();
  for (const member of interfaces.flatMap(({ members }) => [...members])) {
    if (!member.name || !ts.isIdentifier(member.name)) continue;
    const { text } = member.name;
    const kind = kindOf(member);
    kinds.set(text, (kinds.get(text) ?? kind) === kind ? kind : "property");
  }
  return kinds;
}

/** The name of the member that `node` reads or writes. */
function memberName(node: ts.Node): ts.Identifier | ts.StringLiteralLike | undefined {
  if (ts.isPropertyAccessExpression(node)) return ts.isIdentifier(node.name) ? node.name : undefined;
  if (ts.isElementAccessExpression(node))
    return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression : undefined;
  if (!ts.isBindingElement(node) || !ts.isObjectBindingPattern(node.parent)) return undefined;
  const name = node.propertyName ?? node.name;
  return ts.isIdentifier(name) ? name : undefined;
}

/** Whether `node` names an entry of a page's object that takes any name, such as `dataset`. */
function namesEntry(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  const type = checker.getTypeAtLocation(node.expression);
  return type.getStringIndexType() !== undefined && type.symbol?.declarations?.some(isDomDeclaration) === true;
}

/**
 * What the program uses of its page, or nothing when it does not read the page's `document`. One that asks for it first
 * (`typeof document`) runs without a page, unless it is compiled for one.
 */
export function pageUse({ sourceFiles, checker }: MultiTypedAST, forPage: boolean): PageUse | undefined {
  const own = sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile);
  const document = checker.resolveName("document", undefined, ts.SymbolFlags.Value, false);
  const ofPage = document?.declarations?.find(isDomDeclaration);
  // A script's own declaration joins the library's.
  if (!ofPage || !document!.declarations!.every(isAmbient)) return undefined;
  const reads = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) &&
      node.text === "document" &&
      valueSymbol(node, checker) === document &&
      (forPage ? !ts.isTypeOfExpression(node.parent) : !isGuarded(node))) ||
    ts.forEachChild(node, reads) === true;
  const files = own.filter(reads);
  if (files.length === 0) return undefined;

  const all = pageMembers(ofPage.getSourceFile());
  const members = new Map<string, MemberKind>();
  const visit = (node: ts.Node): void => {
    const name = memberName(node);
    // The name says what the member is, also where the checker does not know the object.
    const kind = name && (all.get(name.text) ?? (namesEntry(node, checker) ? "property" : undefined));
    if (kind) members.set(name.text, kind);
    ts.forEachChild(node, visit);
  };
  own.forEach(visit);
  return { files: new Set(files.map(({ fileName }) => fileName)), members };
}

/** Joins the page library to the program. */
export function joinPage({ files, nameOf }: JavaScriptProgram, use: PageUse): void {
  for (const name of use.files) {
    // Behind the program's own text, whose lines stay where they are.
    files[nameOf(name)] += `\nimport { ${PAGE_NAMES.document} as document } from "${LIBRARY}";\n`;
  }
  files[LIBRARY] = pageLibrary(use.members);
}

/** The typed export through which the page calls a function of the program. */
export const PAGE_ENTRY = `import { ${PAGE_NAMES.callBack} } from "${LIBRARY}";
export function ${CALL_BACK}(number: number): void { ${PAGE_NAMES.callBack}(number); }
`;
