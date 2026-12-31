// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9168, #9298) Finds what a program uses of its page, and joins the page library to it. */
import type { MultiTypedAST } from "../checker/index.js";
import { libraryGlobals } from "../checker/library-globals.js";
import { isDomDeclaration } from "../checker/library-text.js";
import { CALL_BACK, PAGE_LIBRARY } from "../shared/contracts/page-abi.js";
import { ts } from "../ts-api.js";
import { GLOBAL_VALUE_NAMES, HOST_ONLY_GLOBAL_NAMES } from "../shared/contracts/provided-global-name.js";
import { isAmbient, type JavaScriptProgram, ownSources } from "./javascript-program.js";
import { CALLED_BY_PAGE, type LibraryPart, pageGlobal, pageLibrary, type PageNames } from "./page-library.js";
import type { MemberKind } from "./page-objects.js";
import { isAccess, partsOf, runTimeNames } from "./page-names.js";
import { sendsOnlyLiterals } from "./page-scalars.js";
import { pageReads, type PageWarning } from "./page-reads.js";

/** The methods that answer an iterator. */
const ITERATED = new Set(["entries", "keys", "values"]);

/** What gives an object a text or a number of its own. */
const CONVERTED = new Set(["toString", "valueOf", "toPrimitive", "Date"]);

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
  const statements = libraryGlobals(library)?.statements() ?? library.statements;
  const interfaces = statements.filter(ts.isInterfaceDeclaration).filter(isDomDeclaration);
  const all = new Map<string, PageMember>();
  const add = (name: string, kind: MemberKind, text: string): void => {
    const known = all.get(name);
    all.set(name, {
      kind: (known?.kind ?? kind) === kind ? kind : "property",
      declared: `${known?.declared ?? ""}${text}\n`,
    });
  };
  for (const member of interfaces.flatMap(({ members }) => [...members]))
    if (member.name && ts.isIdentifier(member.name)) add(member.name.text, kindOf(member), member.getText(library));
  // TypeScript declares these apart, in lib.dom.iterable.
  for (const name of ITERATED) add(name, "method", `${name}(): Iterator`);
  return all;
}

/** Adds the parts of the library that the page's declaration `text` calls for. */
function addParts(parts: Set<LibraryPart>, text: string): void {
  if (/\bPromise\b/.test(text)) parts.add("promises");
  // A stream stays an object of the page.
  if (/\b(?:ArrayBuffer|Uint8Array)\b/.test(text.replace(/ReadableStream<.*>/g, ""))) parts.add("bytes");
  if (/\b(?:Headers|FormData|URLSearchParams|Iterator)\b/.test(text)) parts.add("iterators");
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

/** Whether `node` gives an object the member that it names. Every object of a page has `toString`. */
const givesMember = (node: ts.Node, name: string): boolean =>
  name !== "toString" &&
  ts.isBinaryExpression(node.parent) &&
  node.parent.left === node &&
  node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;

/** Whether `node` reads a member of a built-in, such as `Object.keys`, or an iterator of a `Map` or the like. */
function isOfRealm(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isPropertyAccessExpression(node)) return false;
  const { expression, name } = node;
  const isLanguages = (symbol: ts.Symbol | undefined): boolean =>
    symbol?.declarations?.every((of) => isAmbient(of) && !isDomDeclaration(of)) === true;
  if (ITERATED.has(name.text) && isLanguages(checker.getTypeAtLocation(expression).symbol)) return true;
  if (!ts.isIdentifier(expression) || expression.text === "globalThis") return false;
  return GLOBAL_VALUE_NAMES.has(expression.text) && isLanguages(checker.getSymbolAtLocation(expression));
}

/** Whether `node` names an entry of a page's object that takes any name, such as `dataset`. */
function namesEntry(node: ts.Node, checker: ts.TypeChecker | undefined): boolean {
  if (!checker || !isAccess(node)) return false;
  const type = checker.getTypeAtLocation(node.expression);
  return type.getStringIndexType() !== undefined && type.symbol?.declarations?.some(isDomDeclaration) === true;
}

/** Whether `node` reads a member of `x.constructor`, which may be a class of the page. */
const isOfConstructor = (node: ts.Node): boolean =>
  ts.isPropertyAccessExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === "constructor";

/** The class whose own member `node` reads, as the class's name: `Node.ELEMENT_NODE` or `window.Node.ELEMENT_NODE`. */
function classOf(node: ts.Node): ts.Identifier | undefined {
  if (!ts.isPropertyAccessExpression(node)) return undefined;
  const { expression } = node;
  const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  return ts.isIdentifier(name) && /^[A-Z]/.test(name.text) ? name : undefined;
}

/** `'name' in X.prototype`, which asks whether the page's class X has a member. */
function probeOf(node: ts.Node): { readonly ofClass: ts.Identifier; readonly name: string } | undefined {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.InKeyword) return undefined;
  const ofClass = classOf(node.right);
  return ofClass && ts.isStringLiteralLike(node.left) ? { ofClass, name: node.left.text } : undefined;
}

/** Whether a call in `node` gives a listener options that are no object written there: a function may hold them. */
const passesOptions = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text.endsWith("EventListener") &&
  node.arguments.length > 2 &&
  !ts.isObjectLiteralExpression(node.arguments[2]!);

/** Whether the value of `name`, or of `x.name`, may become the superclass of a class, also under another name. */
function mayBeExtended(name: ts.Identifier): boolean {
  let value: ts.Node = name;
  if (ts.isPropertyAccessExpression(name.parent) && name.parent.name === name) value = name.parent;
  const { parent } = value;
  if (ts.isPropertyAccessExpression(parent) || ts.isTypeOfExpression(parent)) return false;
  if (ts.isNewExpression(parent)) return parent.expression !== value;
  return !(ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword);
}

/** Whether one of `files` has a class that may extend one of the page's, which `isPageClass` knows by their names. */
function extendsPageClass(files: readonly ts.SourceFile[], isPageClass: (name: ts.Identifier) => boolean): boolean {
  let extendsAny = false;
  let mayExtendPage = false;
  const visit = (node: ts.Node): void => {
    extendsAny ||= ts.isHeritageClause(node) && ts.isClassLike(node.parent);
    mayExtendPage ||= ts.isIdentifier(node) && /^[A-Z]/.test(node.text) && mayBeExtended(node) && isPageClass(node);
    if (!(extendsAny && mayExtendPage)) ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return extendsAny && mayExtendPage;
}

function addTo(sets: Map<string, Set<string>>, key: string, value: string): void {
  sets.set(key, (sets.get(key) ?? new Set()).add(value));
}

const isUint8 = (name: string): boolean => name === "ArrayBuffer" || name === "Uint8Array";

/** Whether the program may ask what kind an object is, as with `Object.prototype.toString.call(value)`. */
const readsTag = (name: ts.Identifier): boolean => {
  if (name.text !== "toString") return name.text === "toStringTag";
  const { parent } = name;
  return !(
    ts.isPropertyAccessExpression(parent) &&
    ts.isCallExpression(parent.parent) &&
    parent.parent.expression === parent
  );
};

const { StringLike, NumberLike, BooleanLike, Undefined, Null, Void } = ts.TypeFlags;
const PRIMITIVE = StringLike | NumberLike | BooleanLike | Undefined | Null | Void;

/** (#10099) Whether the page's global is a function such as `prompt`, which takes and answers only primitive values. */
function givesNoObject(global: ts.Declaration, checker: ts.TypeChecker): boolean {
  if (!ts.isFunctionDeclaration(global) || !global.type) return false;
  const types = [global.type, ...global.parameters.map(({ type }) => type!)].map(checker.getTypeFromTypeNode);
  return types.flatMap(partsOf).every(({ flags }) => (flags & PRIMITIVE) !== 0);
}

/** What the program uses of its page, or nothing when it needs none. */
export function pageUse(ast: MultiTypedAST, forPage: boolean): PageUse {
  const { checker } = ast;
  const own = ownSources(ast);
  const { files, globals, mirrored, replaced, declarationOf, library, warnings } = pageReads(own, checker, forPage);
  if (!library) return { warnings };

  const all = pageMembers(library);
  const members = new Map<string, MemberKind>();
  /** The names that objects have from the program, so that each object of the page must say whether it has them. */
  const given = new Set<string>();
  const realm = new Set<string>();
  const parts = new Set<LibraryPart>();
  const statics = new Map<string, Set<string>>();
  const probed = new Map<string, Set<string>>();
  // (#10411) Only TypeScript supplies index signatures. For js2, the binder knows the declarations of the page.
  // Asking the flow about a member here can analyze an entire file before a computed access needs its type.
  const interfaces = "leavesMemberOpen" in checker ? undefined : checker;
  const declarations = interfaces ?? ast.names;
  /** Whether `name` is a class of the page, by itself or as a member of its window. */
  const isPageClass = (name: ts.Identifier): boolean =>
    declarationOf(name.text) !== undefined &&
    (mirrored.has(name.text) || declarations.getSymbolAtLocation(name)?.declarations?.some(isDomDeclaration) === true);
  const needsNames = runTimeNames(checker, own, (name) => all.has(name));
  // A prototype can reach an untyped delete or an alias of Reflect.deleteProperty.
  let mayDelete = false;
  const visitUseOfObjects = (node: ts.Node): void => {
    mayDelete ||=
      ts.isDeleteExpression(node) ||
      ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === "deleteProperty");
    const name = isOfRealm(node, declarations) ? undefined : memberName(node)?.text;
    if (name !== undefined) {
      // The name says what the member is, also where the checker does not know the object.
      const kind =
        all.get(name)?.kind ?? (namesEntry(node, interfaces) || declarationOf(name) ? "property" : undefined);
      const ofClass = classOf(node);
      const isOfPageClass = ofClass !== undefined && isPageClass(ofClass);
      if (isOfPageClass && name !== "prototype") addTo(statics, ofClass.text, name);
      if (kind === "method" && givesMember(node, name)) given.add(name);
      if (kind) members.set(name, kind);
      else if (isRealmGlobal(name) && isOfWindow(node)) realm.add(name);
      else if (name === "prototype" && (isOfPageClass || isOfConstructor(node))) parts.add("prototypes");
    }
    if (!parts.has("names") && needsNames(node)) parts.add("names");
    const probe = probeOf(node);
    if (probe && isPageClass(probe.ofClass)) addTo(probed, probe.name, probe.ofClass.text);
    if (passesOptions(node)) parts.add("listeners");
    if (node.kind === ts.SyntaxKind.InstanceOfKeyword) parts.add("classes");
    if (ts.isIdentifier(node) && node.text === "handleEvent") parts.add("listeners");
    if (ts.isIdentifier(node) && readsTag(node)) parts.add("tags");
  };
  // Without an object of the page no name in the program stands for a member of one.
  const hasObjects = [...globals, ...mirrored].some((name) => !givesNoObject(declarationOf(name)!, checker));
  const visit = (node: ts.Node): void => {
    if (hasObjects) visitUseOfObjects(node);
    // A program that only takes them asks with `typeof value === "bigint"`.
    if (ts.isBigIntLiteral(node) || (ts.isStringLiteralLike(node) && node.text === "bigint")) parts.add("bigints");
    if (ts.isIdentifier(node)) {
      if (/bigint/i.test(node.text)) parts.add("bigints");
      if (isUint8(node.text)) parts.add("bytes");
      if (CONVERTED.has(node.text)) parts.add("conversions");
    }
    ts.forEachChild(node, visit);
  };
  own.forEach(visit);
  for (const name of given) members.set(name, "assignedMethod");
  if (statics.size > 0) parts.add("statics");
  if (extendsPageClass(own, isPageClass)) parts.add("subclasses");
  if (mayDelete && (parts.has("prototypes") || parts.has("subclasses"))) parts.add("names");
  for (const name of members.keys()) addParts(parts, all.get(name)?.declared ?? "");
  for (const name of globals) addParts(parts, declarationOf(name)!.getText());
  return { warnings, joined: { files, globals, members, realm, statics, probed, mirrored, replaced, parts } };
}

/** Joins the page library and returns the entry it needs for host callbacks. */
export function joinPage(
  { files, nameOf }: JavaScriptProgram,
  use: JoinedPage,
  jsStrings = false,
  source?: ts.SourceFile,
): string {
  for (const [file, globals] of use.files) {
    const names = [...globals].map((name) => `${pageGlobal(name)} as ${name}`).join(", ");
    // Behind the program's own text, whose lines stay where they are.
    files[nameOf(file)] += `\nimport { ${names} } from "${PAGE_LIBRARY}";\n`;
  }
  const scalar = !!source && sendsOnlyLiterals(source, use);
  files[PAGE_LIBRARY] = pageLibrary(use, jsStrings, scalar);
  return scalar ? "" : PAGE_ENTRY;
}

/** The typed export through which the page calls a function of the program. */
const PAGE_ENTRY = `import { ${CALLED_BY_PAGE} } from "${PAGE_LIBRARY}";
export function ${CALL_BACK}(number: number): void { ${CALLED_BY_PAGE}(number); }
`;
