// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9168, #9298) Finds what a program uses of its page, and joins the page library to it. */
import { isDomDeclaration, type MultiTypedAST } from "../checker/index.js";
import { CALL_BACK } from "../shared/contracts/page-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { ts } from "../ts-api.js";
import { GLOBAL_VALUE_NAMES } from "../shared/contracts/provided-global-name.js";
import { type JavaScriptProgram, ownSources } from "./javascript-program.js";
import {
  CALLED_BY_PAGE,
  type LibraryPart,
  type MemberKind,
  pageGlobal,
  pageLibrary,
  type PageNames,
} from "./page-library.js";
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

/** The names that elements, their styles, documents and events have, without constants. */
function namesOnElements(library: ts.SourceFile): string[] {
  const names = new Set<string>();
  const seen = new Set<string>();
  const interfaces = library.statements.filter(ts.isInterfaceDeclaration);
  const add = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const declaration of interfaces.filter((of) => of.name.text === name)) {
      for (const { name: member } of declaration.members)
        if (member && ts.isIdentifier(member) && /[a-z]/.test(member.text)) names.add(member.text);
      for (const { expression } of declaration.heritageClauses?.flatMap(({ types }) => [...types]) ?? [])
        if (ts.isIdentifier(expression)) add(expression.text);
    }
  };
  for (const { name } of interfaces)
    if (/^(?:(?:HTML|SVG|MathML)\w*Element|\w*Event|CSSStyleDeclaration|Document)$/.test(name.text)) add(name.text);
  return [...names];
}

/** Adds the parts of the library that the page's declaration `text` calls for. */
function addParts(parts: Set<LibraryPart>, text: string): void {
  if (/\bPromise\b/.test(text)) parts.add("promises");
  // A stream stays an object of the page.
  if (/\b(?:ArrayBuffer|Uint8Array)\b/.test(text.replace(/ReadableStream<.*>/g, ""))) parts.add("bytes");
}

/** Whether `node` reads a member of the window by the window's name. */
const isOfWindow = (node: ts.Node): boolean =>
  ts.isPropertyAccessExpression(node) &&
  ts.isIdentifier(node.expression) &&
  (node.expression.text === "window" || node.expression.text === "self");

/** The name of the member that `node` reads or writes. */
function memberName(node: ts.Node): ts.Identifier | ts.StringLiteralLike | undefined {
  if (ts.isPropertyAccessExpression(node)) return ts.isIdentifier(node.name) ? node.name : undefined;
  if (ts.isElementAccessExpression(node))
    return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression : undefined;
  if (!ts.isBindingElement(node) || !ts.isObjectBindingPattern(node.parent)) return undefined;
  const name = node.propertyName ?? node.name;
  return ts.isIdentifier(name) ? name : undefined;
}

/** The class whose own member `node` reads, by the class's name: `Node.ELEMENT_NODE` or `window.Node.ELEMENT_NODE`. */
function classOf(node: ts.Node): string | undefined {
  if (!ts.isPropertyAccessExpression(node)) return undefined;
  const { expression } = node;
  const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  return ts.isIdentifier(name) && /^[A-Z]/.test(name.text) ? name.text : undefined;
}

/** Whether `node` names an entry of a page's object that takes any name, such as `dataset`. */
function namesEntry(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  const type = checker.getTypeAtLocation(node.expression);
  return type.getStringIndexType() !== undefined && type.symbol?.declarations?.some(isDomDeclaration) === true;
}

/** Whether `node` may read or write a member of a page's object by a name that is only known when it runs. */
function computesName(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isElementAccessExpression(node) || ts.isStringLiteralLike(node.argumentExpression)) return false;
  const mayBeText = ts.TypeFlags.StringLike | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter;
  const { flags: name } = checker.getTypeAtLocation(node.argumentExpression);
  const object = checker.getTypeAtLocation(node.expression);
  const isOfPage = object.symbol?.declarations?.some(isDomDeclaration) === true;
  return (name & (mayBeText | ts.TypeFlags.Union)) !== 0 && (isOfPage || (object.flags & ts.TypeFlags.Any) !== 0);
}

const isUint8 = (name: string): boolean => name === "ArrayBuffer" || name === "Uint8Array";

/** What the program uses of its page, or nothing when it needs none. */
export function pageUse(ast: MultiTypedAST, forPage: boolean): PageUse {
  const { checker } = ast;
  const own = ownSources(ast);
  const { files, globals, mirrored, declarationOf, library, warnings } = pageReads(own, checker, forPage);
  if (!library) return { warnings };

  const all = pageMembers(library);
  const members = new Map<string, MemberKind>();
  const realm = new Set<string>();
  const statics = new Map<string, Set<string>>();
  const parts = new Set<LibraryPart>();
  let computes = false;
  const globalClasses = [...globals, ...mirrored].some((name) => /^[A-Z]/.test(name));
  const visit = (node: ts.Node): void => {
    const name = memberName(node)?.text;
    if (name !== undefined) {
      // The name says what the member is, also where the checker does not know the object.
      const isProperty = namesEntry(node, checker) || declarationOf(name) || isOfWindow(node);
      const kind = all.get(name)?.kind ?? (GLOBAL_VALUE_NAMES.has(name) || !isProperty ? undefined : "property");
      const ofClass = classOf(node);
      if (ofClass !== undefined && name !== "prototype" && declarationOf(ofClass))
        statics.set(ofClass, (statics.get(ofClass) ?? new Set()).add(name));
      else if (kind) members.set(name, kind);
      else if (GLOBAL_VALUE_NAMES.has(name) && isOfWindow(node)) realm.add(name);
    }
    if (node.kind === ts.SyntaxKind.InstanceOfKeyword) parts.add("classes");
    if (globalClasses && ts.isHeritageClause(node) && ts.isClassLike(node.parent)) parts.add("subclasses");
    if (ts.isIdentifier(node) && node.text === "handleEvent") parts.add("listeners");
    computes ||= computesName(node, checker);
    if (ts.isIdentifier(node) && isUint8(node.text)) parts.add("bytes");
    ts.forEachChild(node, visit);
  };
  own.forEach(visit);
  for (const name of members.keys()) addParts(parts, all.get(name)?.declared ?? "");
  for (const name of globals) addParts(parts, declarationOf(name)!.getText());
  const computed = computes ? namesOnElements(library).filter((name) => !members.has(name)) : [];
  return { warnings, joined: { files, globals, members, computed, realm, statics, mirrored, parts } };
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
