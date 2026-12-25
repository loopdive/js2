// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9168, #9298) Finds what a program uses of its page, and joins the page library to it. */
import { isDomDeclaration, type MultiTypedAST } from "../checker/index.js";
import { CALL_BACK } from "../shared/contracts/page-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { ts } from "../ts-api.js";
import { GLOBAL_VALUE_NAMES } from "../shared/contracts/provided-global-name.js";
import type { JavaScriptProgram } from "./javascript-program.js";
import { isGuarded, valueSymbol } from "./name-reads.js";
import {
  CALLED_BY_PAGE,
  type LibraryPart,
  type MemberKind,
  pageGlobal,
  pageLibrary,
  type PageNames,
} from "./page-library.js";

const LIBRARY = `${VALUE_BRIDGE_PREFIX}page.js`;

export interface PageUse extends PageNames {
  /** The page's globals that each file reads. */
  readonly files: ReadonlyMap<string, ReadonlySet<string>>;
}

const kindOf = (declaration: ts.Node): MemberKind => (ts.isMethodSignature(declaration) ? "method" : "property");

const isAmbient = (declaration: ts.Declaration): boolean =>
  (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) !== 0;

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

/** The parts of the library that a program needs which uses what `declared` says, `texts` being its own. */
function libraryParts(declared: readonly string[], texts: readonly string[]): Set<LibraryPart> {
  // A stream stays an object of the page.
  const hasBytes = (text: string): boolean =>
    /\b(?:ArrayBuffer|Uint8Array)\b/.test(text.replace(/ReadableStream<.*>/g, ""));
  const parts = new Set<LibraryPart>();
  if (texts.some((text) => /\binstanceof\b/.test(text))) parts.add("classes");
  if (declared.some((text) => /\bPromise\b/.test(text))) parts.add("promises");
  if ([...declared, ...texts].some(hasBytes)) parts.add("bytes");
  return parts;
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
 * Answers what a name means as a global of the page: a name the realm has not, and whose value stays the same object,
 * because a program reads it once.
 */
function pageGlobals(checker: ts.TypeChecker): (name: string) => ts.Symbol | undefined {
  const known = new Map<string, ts.Symbol | undefined>();
  const find = (name: string): ts.Symbol | undefined => {
    if (GLOBAL_VALUE_NAMES.has(name)) return undefined;
    const global = checker.resolveName(name, undefined, ts.SymbolFlags.Value, false);
    // A script's own declaration joins the library's.
    const ofPage = global?.declarations?.find(isDomDeclaration);
    const isOfPage = (declaration: ts.Declaration): boolean => isDomDeclaration(declaration) || isAmbient(declaration);
    if (!ofPage || !global!.declarations!.every(isOfPage)) return undefined;
    const { flags } = checker.getTypeOfSymbolAtLocation(global!, ofPage);
    return flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection) ? global : undefined;
  };
  return (name) => {
    if (!known.has(name)) known.set(name, find(name));
    return known.get(name);
  };
}

/**
 * What the program uses of its page, or nothing when it needs none. A program that asks with `typeof` first runs
 * without a page too, so it only gets one with `forPage`.
 */
export function pageUse({ sourceFiles, checker }: MultiTypedAST, forPage: boolean): PageUse | undefined {
  const own = sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile);
  const globalOf = pageGlobals(checker);
  let needed = forPage;
  const readBy = (file: ts.SourceFile): Set<string> => {
    const names = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        const global = globalOf(node.text);
        if (global && valueSymbol(node, checker) === global) {
          names.add(node.text);
          needed ||= !isGuarded(node);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return names;
  };
  const files = new Map(
    own.map((file) => [file.fileName, readBy(file)] as const).filter(([, names]) => names.size > 0),
  );
  if (files.size === 0 || !needed) return undefined;

  const [anyGlobal] = [...files.values()][0]!;
  const all = pageMembers(globalOf(anyGlobal!)!.declarations!.find(isDomDeclaration)!.getSourceFile());
  const members = new Map<string, MemberKind>();
  const visit = (node: ts.Node): void => {
    const name = memberName(node);
    // The name says what the member is, also where the checker does not know the object.
    const kind =
      name && (all.get(name.text)?.kind ?? (namesEntry(node, checker) || globalOf(name.text) ? "property" : undefined));
    if (kind) members.set(name.text, kind);
    ts.forEachChild(node, visit);
  };
  own.forEach(visit);
  const globals = new Set([...files.values()].flatMap((names) => [...names]));
  const declared = [
    ...[...members.keys()].map((name) => all.get(name)?.declared ?? ""),
    ...[...globals].flatMap((name) =>
      globalOf(name)!
        .declarations!.filter((of) => isDomDeclaration(of) && !ts.isInterfaceDeclaration(of))
        .map((of) => of.getText()),
    ),
  ];
  const parts = libraryParts(
    declared,
    own.map(({ text }) => text),
  );
  return { files, globals, members, parts };
}

/** Joins the page library to the program. */
export function joinPage({ files, nameOf }: JavaScriptProgram, use: PageUse): void {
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
