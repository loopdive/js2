// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9298) Finds the globals of its page that a program reads. */
import { isDomDeclaration } from "../checker/library-text.js";
import { LIBRARY_GLOBALS, LIBRARY_GLOBALS_BESIDE_PAGE } from "../compiler/global-libraries.js";
import { GLOBAL_VALUE_NAMES } from "../shared/contracts/provided-global-name.js";
import { ts } from "../ts-api.js";
import { isAmbient } from "./javascript-program.js";
import { isGuarded, isInheritedGlobal, valueSymbol } from "./name-reads.js";

export interface PageWarning {
  readonly at: ts.Node;
  readonly message: string;
}

interface PageReads {
  /** The globals each file reads. */
  readonly files: ReadonlyMap<string, ReadonlySet<string>>;
  readonly globals: ReadonlySet<string>;
  /** The globals that the program may read as members of `globalThis`. */
  readonly mirrored: ReadonlySet<string>;
  /** The globals that the program may replace there, and reads by their name alone too. */
  readonly replaced: ReadonlySet<string>;
  /** The page's declaration of a global that a program can read. */
  readonly declarationOf: (name: string) => ts.Declaration | undefined;
  /** The page's library, when the program needs a page. */
  readonly library?: ts.SourceFile;
  readonly warnings: readonly PageWarning[];
}

/** The names that the scripts among `files` declare. One that the page has too stands for the page's in the checker. */
function scriptNames(files: readonly ts.SourceFile[]): Set<string> {
  const names = new Set<string>();
  const add = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.add(name.text);
    else for (const element of name.elements) if (ts.isBindingElement(element)) add(element.name);
  };
  for (const statement of files.filter((file) => !ts.isExternalModule(file)).flatMap((file) => [...file.statements])) {
    const declared = ts.isVariableStatement(statement) ? statement.declarationList.declarations : [statement];
    for (const declaration of declared as readonly ts.VariableDeclaration[])
      if (declaration.name && !isAmbient(declaration)) add(declaration.name);
  }
  return names;
}

function isAssigned(target: ts.Expression): boolean {
  const { parent } = target;
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
    return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken;
  if (!ts.isBinaryExpression(parent) || parent.left !== target) return false;
  const { kind } = parent.operatorToken;
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/** Collects what a program reads of the page as members of `globalThis`, or of a variable that may hold it. */
class GlobalThisReads {
  /** The page's names behind a dot, and those behind `globalThis` itself. */
  private readonly members: ts.Identifier[] = [];
  readonly direct: ts.Identifier[] = [];
  /** What the program reads of its window by the window's name. */
  private readonly ofWindow = new Set<string>();
  /** The files that name `globalThis`; where one does more than read its members, another name may stand for it. */
  private readonly files = new Set<ts.SourceFile>();
  private isRenamed = false;
  /** Texts of the program, each of which may be the key in `globalThis[key]`. */
  private readonly texts = new Set<string>();

  /** The page's names behind a dot that may be members of `globalThis`. */
  private get own(): readonly ts.Identifier[] {
    return this.isRenamed ? this.members : this.direct;
  }

  addGlobalThis(file: ts.SourceFile, node: ts.Identifier): void {
    const { parent } = node;
    this.files.add(file);
    this.isRenamed ||= !(ts.isPropertyAccessExpression(parent) && parent.expression === node);
  }

  /** Notes the member `name`, and says whether it is one of `globalThis` itself. */
  addMember(name: ts.Identifier, { expression }: ts.PropertyAccessExpression): boolean {
    this.members.push(name);
    const holder = ts.isIdentifier(expression) ? expression.text : undefined;
    if (holder === "globalThis") this.direct.push(name);
    if (holder === "window" || holder === "self") this.ofWindow.add(name.text);
    return holder === "globalThis";
  }

  /** The names that need a copy of the page's value, of those that `isGlobal` finds in the page. */
  mirrored(isGlobal: (name: string) => boolean): Set<string> {
    return new Set(this.own.map(({ text }) => text).filter(isGlobal));
  }

  /** The names that the program may assign, of those that `isGlobal` finds in the page. */
  replaced(isGlobal: (name: string) => boolean): Set<string> {
    const assigned = this.own.filter(({ parent }) => isAssigned(parent as ts.Expression)).map(({ text }) => text);
    return new Set([...assigned, ...(this.isRenamed ? this.texts : [])].filter(isGlobal));
  }

  isOfWindow(name: string): boolean {
    return this.ofWindow.has(name);
  }

  addText(text: string): void {
    this.texts.add(text);
  }

  get fileNames(): string[] {
    return [...this.files].map(({ fileName }) => fileName);
  }
}

/**
 * What the program reads of its page. A program that asks with `typeof` first runs without a page too, so it only gets
 * one with `forPage`.
 */
export function pageReads(files: readonly ts.SourceFile[], checker: ts.TypeChecker, forPage: boolean): PageReads {
  const own = scriptNames(files);
  const symbols = new Map<string, ts.Symbol | undefined>();
  /** The page's global `name`, unless the realm, js2's clock or the program has one. */
  const symbolOf = (name: string): ts.Symbol | undefined => {
    if (!symbols.has(name)) {
      const global =
        GLOBAL_VALUE_NAMES.has(name) ||
        LIBRARY_GLOBALS_BESIDE_PAGE.has(name) ||
        isInheritedGlobal(name) ||
        own.has(name)
          ? undefined
          : checker.resolveName(name, undefined, ts.SymbolFlags.Value, false);
      const isOfPage = global?.declarations?.some(isDomDeclaration) === true;
      // The program may declare the page's global once more. In JavaScript the checker takes `document.title = ""` for
      // a declaration of `document` too.
      const isShared =
        global?.declarations?.every((of) => isDomDeclaration(of) || isAmbient(of) || ts.isExpression(of)) === true;
      symbols.set(name, isOfPage && isShared ? global : undefined);
    }
    return symbols.get(name);
  };
  const assigned = new Set<string>();
  /** A program reads a global once, so its value must stay the same object. */
  const declarationOf = (name: string): ts.Declaration | undefined => {
    const symbol = assigned.has(name) ? undefined : symbolOf(name);
    const declaration = symbol?.declarations!.find((of) => isDomDeclaration(of) && !ts.isInterfaceDeclaration(of));
    if (!declaration) return undefined;
    const { flags } = checker.getTypeOfSymbolAtLocation(symbol!, declaration);
    return flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection) ? declaration : undefined;
  };
  /** Whether `name` is a function or a class. The window has these as plain members, which a program can replace. */
  const isReplaceable = (name: string): boolean => {
    const declaration = declarationOf(name);
    if (!declaration) return false;
    const type = checker.getTypeOfSymbolAtLocation(symbolOf(name)!, declaration);
    return type.getCallSignatures().length + type.getConstructSignatures().length > 0;
  };

  const warnings: PageWarning[] = [];
  const replacements: ts.Identifier[] = [];
  const reads: { readonly file: ts.SourceFile; readonly name: ts.Identifier }[] = [];
  const ofGlobal = new GlobalThisReads();
  const warnUnreached = (at: ts.Identifier): void => {
    const message = `This assignment does not reach the page. Write 'window.${at.text}' for the page's '${at.text}'.`;
    warnings.push({ at, message });
  };
  const visit = (file: ts.SourceFile, node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === "globalThis") {
      ofGlobal.addGlobalThis(file, node);
    } else if (ts.isStringLiteralLike(node)) {
      ofGlobal.addText(node.text);
    } else if (ts.isIdentifier(node) && symbolOf(node.text)) {
      const { text: name, parent } = node;
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
        if (ofGlobal.addMember(node, parent) && isAssigned(parent)) replacements.push(node);
      } else if (ts.isPropertyAssignment(parent) && parent.name === node) {
        ofGlobal.addText(name);
      } else if (valueSymbol(node, checker) === symbolOf(name)) {
        if (isAssigned(node)) {
          assigned.add(name);
          warnUnreached(node);
        } else reads.push({ file, name: node });
      }
    }
    ts.forEachChild(node, (child) => visit(file, child));
  };
  for (const file of files) visit(file, file);
  for (const at of replacements) if (!isReplaceable(at.text) || ofGlobal.isOfWindow(at.text)) warnUnreached(at);

  const byFile = new Map<string, Set<string>>();
  for (const { file, name } of reads.filter(({ name }) => declarationOf(name.text)))
    byFile.set(file.fileName, (byFile.get(file.fileName) ?? new Set()).add(name.text));
  const globals = new Set([...byFile.values()].flatMap((names) => [...names]));
  const mirrored = ofGlobal.mirrored((name) => declarationOf(name) !== undefined);
  const replaced = ofGlobal.replaced((name) => globals.has(name) && isReplaceable(name));
  const used = reads.filter(({ name }) => !ts.isTypeOfExpression(name.parent));
  // What js2 has itself needs no page, but where there is one its functions take only the page's objects.
  const isLacking = (name: string): boolean => !LIBRARY_GLOBALS.has(name);
  const lacking = used.filter(({ name }) => isLacking(name.text));
  const needsPage = lacking.some(({ name }) => globals.has(name.text) && !isGuarded(name, checker));
  const [anyName] = [...globals, ...[...mirrored].filter(isLacking)];
  if (anyName === undefined || !(forPage || needsPage)) {
    const [first] = globals.size > 0 ? lacking : [];
    const withoutPage = `it is compiled to run without a page. The option platform: "web" gives it one.`;
    if (first) {
      const message = `The program asks for '${first.name.text}' before it uses it, so ${withoutPage}`;
      warnings.push({ at: first.name, message });
    }
    const member = ofGlobal.direct.find(({ text }) => isLacking(text));
    if (member) {
      const message = `Reading 'globalThis.${member.text}' does not show that the program needs a page, so ${withoutPage}`;
      warnings.push({ at: member, message });
    }
    return { files: byFile, globals, mirrored, replaced, declarationOf, warnings };
  }
  for (const fileName of mirrored.size > 0 ? ofGlobal.fileNames : [])
    if (!byFile.has(fileName)) byFile.set(fileName, new Set());
  const ofPage = used.filter(({ name: { text } }) => !globals.has(text) && !assigned.has(text));
  const lost = ofGlobal.direct.filter((name) => !mirrored.has(name.text) && !isAssigned(name.parent as ts.Expression));
  for (const at of [...ofPage.map(({ name }) => name), ...lost])
    warnings.push({ at, message: `js2 does not support '${at.text}' yet. Write 'window.${at.text}'.` });
  const library = declarationOf(anyName)!.getSourceFile();
  return { files: byFile, globals, mirrored, replaced, declarationOf, library, warnings };
}
