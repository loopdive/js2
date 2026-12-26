// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9168, #9298) Finds what a program uses of its page, and joins the page library to it. */
import { isDomDeclaration, type MultiTypedAST } from "../checker/index.js";
import { CALL_BACK } from "../shared/contracts/page-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { ts } from "../ts-api.js";
import { GLOBAL_VALUE_NAMES, HOST_ONLY_GLOBAL_NAMES } from "../shared/contracts/provided-global-name.js";
import { type JavaScriptProgram, ownSources } from "./javascript-program.js";
import {
  CALLED_BY_PAGE,
  type LibraryPart,
  type MemberKind,
  pageGlobal,
  pageLibrary,
  type PageNames,
} from "./page-library.js";
import { runTimeNames } from "./page-names.js";
import { pageReads, type PageWarning } from "./page-reads.js";

const LIBRARY = `${VALUE_BRIDGE_PREFIX}page.js`;

/** What joins a program that needs its page. */
interface JoinedPage extends PageNames {
  /** The page's globals that each file reads. */
  readonly files: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface PageUse {
  readonly joined?: JoinedPage;
  readonly warnings: readonly PageWarning[];
}

const kindOf = (declaration: ts.Node): MemberKind => (ts.isMethodSignature(declaration) ? "method" : "property");

interface PageMember {
  readonly kind: MemberKind;
  /** How the page's interfaces declare it. */
  readonly declared: string;
}

/** Every member of the page's interfaces, by name. */
function pageMembers(library: ts.SourceFile): Map<string, PageMember> {
  const interfaces = library.statements.filter(ts.isInterfaceDeclaration).filter(isDomDeclaration);
  const all = new Map<string, PageMember>();
  for (const member of interfaces.flatMap(({ members }) => [...members])) {
    if (!member.name || !ts.isIdentifier(member.name)) continue;
    const kind = kindOf(member);
    const known = all.get(member.name.text);
    all.set(member.name.text, {
      kind: (known?.kind ?? kind) === kind ? kind : "property",
      declared: `${known?.declared ?? ""}${member.getText(library)}\n`,
    });
  }
  return all;
}

/** Adds the parts of the library that the page's declaration `text` calls for. */
function addParts(parts: Set<LibraryPart>, text: string): void {
  if (/\bPromise\b/.test(text)) parts.add("promises");
  // A stream stays an object of the page.
  if (/\b(?:ArrayBuffer|Uint8Array)\b/.test(text.replace(/ReadableStream<.*>/g, ""))) parts.add("bytes");
}

const isWindow = (node: ts.Node): boolean => ts.isIdentifier(node) && (node.text === "window" || node.text === "self");

/** Whether the window has `name` from the realm. Node's `process` is no member of a page's window. */
const isRealmGlobal = (name: string): boolean => GLOBAL_VALUE_NAMES.has(name) && !HOST_ONLY_GLOBAL_NAMES.has(name);

/** Whether `node` reads a member of the window by the window's name, or looks for one there. */
const isOfWindow = (node: ts.Node): boolean =>
  ts.isPropertyAccessExpression(node) ? isWindow(node.expression) : ts.isBinaryExpression(node) && isWindow(node.right);

/** The name of the member that `node` reads, writes or looks for. */
function memberName(node: ts.Node): ts.Identifier | ts.StringLiteralLike | undefined {
  if (ts.isPropertyAccessExpression(node)) return ts.isIdentifier(node.name) ? node.name : undefined;
  if (ts.isElementAccessExpression(node))
    return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression : undefined;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword)
    return ts.isStringLiteralLike(node.left) ? node.left : undefined;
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

/** Whether `node` reads a member of a class of the page: `HTMLInputElement.prototype` or `x.constructor.prototype`. */
function isClassOfPage(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isPropertyAccessExpression(node)) return false;
  const { expression } = node;
  return ts.isPropertyAccessExpression(expression)
    ? expression.name.text === "constructor"
    : checker.getSymbolAtLocation(expression)?.declarations?.some(isDomDeclaration) === true;
}

const isUint8 = (name: string): boolean => name === "ArrayBuffer" || name === "Uint8Array";

/** What the program uses of its page, or nothing when it needs none. */
export function pageUse(ast: MultiTypedAST, forPage: boolean): PageUse {
  const { checker } = ast;
  const own = ownSources(ast);
  const { files, globals, declarationOf, library, warnings } = pageReads(own, checker, forPage);
  if (!library) return { warnings };

  const all = pageMembers(library);
  const members = new Map<string, MemberKind>();
  const realm = new Set<string>();
  const parts = new Set<LibraryPart>();
  const needsNames = runTimeNames(checker, (name) => all.has(name));
  const visit = (node: ts.Node): void => {
    const name = memberName(node)?.text;
    if (name !== undefined) {
      // The name says what the member is, also where the checker does not know the object.
      const kind = all.get(name)?.kind ?? (namesEntry(node, checker) || declarationOf(name) ? "property" : undefined);
      if (kind) members.set(name, kind);
      else if (isRealmGlobal(name) && isOfWindow(node)) realm.add(name);
      else if (name === "prototype" && isClassOfPage(node, checker)) parts.add("prototypes");
    }
    if (!parts.has("names") && needsNames(node)) parts.add("names");
    if (node.kind === ts.SyntaxKind.InstanceOfKeyword) parts.add("classes");
    if (ts.isIdentifier(node) && isUint8(node.text)) parts.add("bytes");
    ts.forEachChild(node, visit);
  };
  own.forEach(visit);
  for (const name of members.keys()) addParts(parts, all.get(name)?.declared ?? "");
  for (const name of globals) addParts(parts, declarationOf(name)!.getText());
  return { warnings, joined: { files, globals, members, realm, parts } };
}

/** Joins the page library to the program. */
export function joinPage({ files, nameOf }: JavaScriptProgram, use: JoinedPage): void {
  for (const [file, globals] of use.files) {
    const names = [...globals].map((name) => `${pageGlobal(name)} as ${name}`).join(", ");
    // Behind the program's own text, whose lines stay where they are.
    files[nameOf(file)] += `\nimport { ${names} } from "${LIBRARY}";\n`;
  }
  files[LIBRARY] = pageLibrary(use);
}

/** The typed export through which the page calls a function of the program. */
export const PAGE_ENTRY = `import { ${CALLED_BY_PAGE} } from "${LIBRARY}";
export function ${CALL_BACK}(number: number): void { ${CALLED_BY_PAGE}(number); }
`;
