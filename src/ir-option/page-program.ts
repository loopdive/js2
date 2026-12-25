// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9168) Finds what a program uses of its page, and joins the page library to it. */
import { isDomDeclaration, type MultiTypedAST } from "../checker/index.js";
import { CALL_BACK } from "../shared/contracts/page-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { ts } from "../ts-api.js";
import { javaScriptName, type JavaScriptProgram } from "./javascript-program.js";
import { type MemberKind, PAGE_EXCHANGE_SOURCE, PAGE_NAMES, pageLibrary } from "./page-library.js";

const LIBRARY = `${VALUE_BRIDGE_PREFIX}page.js`;
const EXCHANGE = `${VALUE_BRIDGE_PREFIX}page_exchange.ts`;

export interface PageUse {
  /** The files that read `document`. */
  readonly files: ReadonlySet<string>;
  /** The names the program uses that objects of a page have. */
  readonly members: ReadonlyMap<string, MemberKind>;
}

const kindOf = (declaration: ts.Node): MemberKind => (ts.isMethodSignature(declaration) ? "method" : "property");

const isOfPage = (symbol: ts.Symbol | undefined): boolean => symbol?.declarations?.some(isDomDeclaration) === true;

/** Every member of the page's interfaces, by name. */
function pageMembers(library: ts.SourceFile): Map<string, MemberKind> {
  const interfaces = library.statements.filter(ts.isInterfaceDeclaration).filter(isDomDeclaration);
  return new Map(
    interfaces.flatMap(({ members }) =>
      members.flatMap((member): [string, MemberKind][] =>
        member.name && ts.isIdentifier(member.name) ? [[member.name.text, kindOf(member)]] : [],
      ),
    ),
  );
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

/** What the program uses of its page, or nothing when it does not read the page's `document`. */
export function pageUse({ sourceFiles, checker }: MultiTypedAST): PageUse | undefined {
  const own = sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile);
  const document = checker.resolveName("document", undefined, ts.SymbolFlags.Value, false);
  if (!document || !isOfPage(document)) return undefined;
  const isDocument = (node: ts.Node): boolean =>
    ts.isIdentifier(node) &&
    node.text === "document" &&
    (ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node)) === document;
  const reads = (node: ts.Node): boolean => isDocument(node) || ts.forEachChild(node, reads) === true;
  const files = own.filter(reads);
  if (files.length === 0) return undefined;

  const all = pageMembers(document.declarations![0]!.getSourceFile());
  const members = new Map<string, MemberKind>();
  const visit = (node: ts.Node): void => {
    const name = memberName(node);
    if (name && all.has(name.text)) {
      // Where the checker does not know the object, the name says what it is.
      const declaration = checker.getSymbolAtLocation(name)?.declarations?.find(isDomDeclaration);
      members.set(name.text, declaration ? kindOf(declaration) : (members.get(name.text) ?? all.get(name.text)!));
    }
    ts.forEachChild(node, visit);
  };
  own.forEach(visit);
  return { files: new Set(files.map(({ fileName }) => fileName)), members };
}

/** Joins the page library to the program. */
export function joinPage({ files }: JavaScriptProgram, use: PageUse): void {
  for (const name of use.files) {
    // Behind the program's own text, whose lines stay where they are.
    files[javaScriptName(name)] += `\nimport { ${PAGE_NAMES.document} as document } from "${LIBRARY}";\n`;
  }
  files[LIBRARY] = pageLibrary(use.members, EXCHANGE);
  files[EXCHANGE] = PAGE_EXCHANGE_SOURCE;
}

/** The typed export through which the page calls a function of the program. */
export const PAGE_ENTRY = `import { ${PAGE_NAMES.callBack} } from "${LIBRARY}";
export function ${CALL_BACK}(number: number): void { ${PAGE_NAMES.callBack}(number); }
`;
