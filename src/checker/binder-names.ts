// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9750) What a name in a JavaScript file means, or (#9962) in a TypeScript file without its types, found in the tables
 * that TypeScript's binder leaves at the nodes: a scope's `locals`, a module's `exports` and a declaration's `symbol`. A
 * name that no scope of the file declares is a global (`global-names.ts`). TypeScript answers for the rest: `arguments`,
 * `undefined`, `globalThis`, and the `require`, `module` and `exports` of a CommonJS file. (#9867) Not for a parameter or
 * a local of these names, though: of the `module` in `module.exports = x` TypeScript says that it is the file's,
 * whichever it is.
 */
import { isLabelName } from "../shared/identifier-positions.js";
import { isJavaScriptSyntax } from "../shared/js-source-file.js";
import { ts } from "../ts-api.js";
import { globalNames } from "./global-names.js";
import type { CommonJsFile } from "./private-script-names.js";
import { programTypeChecker } from "./program-type-checker.js";
import type { SourceProgram } from "./source-program.js";

/** The binder's fields, which TypeScript's public types leave out. */
type BoundSymbol = ts.Symbol & { readonly exportSymbol?: ts.Symbol };
interface BoundNode extends CommonJsFile {
  readonly locals?: ReadonlyMap<string, BoundSymbol>;
  readonly symbol?: BoundSymbol;
  readonly parent: BoundNode;
}

type BoundFile = ts.SourceFile & BoundNode;

const { SymbolFlags } = ts;
const ANY_MEANING = SymbolFlags.Value | SymbolFlags.Type | SymbolFlags.Namespace;
const isFile = (node: BoundNode): node is BoundFile => ts.isSourceFile(node);
const nameOf = (scope: BoundNode): string | undefined =>
  ts.isFunctionExpression(scope) || ts.isClassExpression(scope) ? scope.name?.text : undefined;

const hasArguments = (scope: ts.Node): boolean => ts.isFunctionLike(scope) && !ts.isArrowFunction(scope);

/** Code in an enum or a namespace names the members of all its declarations. */
const hasMembersInScope = (scope: ts.Node): boolean => ts.isEnumDeclaration(scope) || ts.isModuleDeclaration(scope);

/** What `name` means at `place`. */
function boundName(
  name: string,
  place: ts.Node,
  meaning: ts.SymbolFlags,
  outside: () => ts.Symbol | undefined,
): ts.Symbol | undefined {
  const key = ts.escapeLeadingUnderscores(name) as string;
  let from: BoundNode | undefined;
  for (let scope = place as BoundNode | undefined; scope; from = scope, scope = scope.parent) {
    const local = scope.locals?.get(key);
    // Which meanings the target of an import has is known to its own module.
    if (local && local.flags & (meaning | SymbolFlags.Alias) && !isHiddenFrom(from, local, scope)) return local;
    const member = hasMembersInScope(scope) ? scope.symbol?.exports?.get(key as ts.__String) : undefined;
    if (member && member.flags & (meaning | SymbolFlags.Alias)) return member;
    if (isFile(scope)) return exportedAs(key, scope, meaning) ?? outside();
    if (name === "arguments" && hasArguments(scope)) return outside();
    if (nameOf(scope) === name && scope.symbol && scope.symbol.flags & meaning) return scope.symbol;
  }
  return outside();
}

/** The declaration that `file` exports, which its own code sees as `key`. */
function exportedAs(key: string, file: BoundFile, meaning: ts.SymbolFlags): ts.Symbol | undefined {
  const { locals, symbol } = file;
  // `exports.a = 1` declares no variable.
  if (!ts.isExternalModule(file) || file.commonJsModuleIndicator) return undefined;
  const exported = locals?.get(key)?.exportSymbol ?? symbol?.exports?.get(key as ts.__String);
  return exported && exported.flags & meaning & ~SymbolFlags.Alias ? exported : undefined;
}

/** A parameter does not see the variables of the body, and a computed name sees neither those nor the parameters. */
function isHiddenFrom(
  from: BoundNode | undefined,
  { flags, valueDeclaration }: BoundSymbol,
  scope: BoundNode,
): boolean {
  if (!from || !ts.isFunctionLike(scope) || !(flags & SymbolFlags.Variable)) return false;
  const { body } = scope as ts.FunctionLikeDeclaration;
  if (from === body) return false;
  if (!ts.isParameter(from)) return (flags & SymbolFlags.FunctionScopedVariable) !== 0;
  return !!body && !!valueDeclaration && valueDeclaration.pos >= body.pos && valueDeclaration.end <= body.end;
}

/**
 * The checker of `program`, whose answers for the variables that the names of JavaScript files mean, and for the names of
 * globals, come from the binder's tables.
 */
export function boundNames(program: SourceProgram): ts.TypeChecker {
  const checker = programTypeChecker(program);
  const globals = globalNames(program);
  const { getMergedSymbol } = checker as unknown as { getMergedSymbol(symbol: ts.Symbol): ts.Symbol };
  // The one symbol for all of a variable's declarations, whichever question it answers.
  const merged = (symbol: ts.Symbol | undefined) => symbol && getMergedSymbol(symbol);
  const global = (name: string, meaning: ts.SymbolFlags): ts.Symbol | undefined => {
    if (name === "arguments") return undefined; // in a function never the global
    const symbol = merged(globals(ts.escapeLeadingUnderscores(name) as string));
    return symbol && symbol.flags & meaning ? symbol : undefined;
  };
  const exportedLocal = ({ propertyName, name }: ts.ExportSpecifier): ts.Symbol | undefined => {
    const local = propertyName ?? name;
    return ts.isIdentifier(local) ? merged(boundName(local.text, local, ANY_MEANING, () => undefined)) : undefined;
  };
  return {
    ...checker,
    getExportSpecifierLocalTargetSymbol: (node) =>
      (isLocalExport(node) && isJavaScript(node) ? exportedLocal(node) : undefined) ??
      checker.getExportSpecifierLocalTargetSymbol(node),
    getSymbolAtLocation(node) {
      const other = () => checker.getSymbolAtLocation(node);
      if (!ts.isIdentifier(node) || !isJavaScript(node)) return other();
      if (isLocalExport(node.parent) && node.parent.name !== node) return exportedLocal(node.parent) ?? other();
      if (!isVariable(node)) return other();
      if (!WRAPPER_NAMES.test(node.text))
        return merged(symbolAt(node, () => global(node.text, SymbolFlags.Value) ?? other()));
      // The binder has a variable of its own for the file's `module`.
      const own = symbolAt(node, () => undefined);
      return own && !(own.flags & SymbolFlags.ModuleExports) ? merged(own) : other();
    },
    resolveName(name, place, meaning, excludeGlobals) {
      const other = () => checker.resolveName(name, place, meaning, excludeGlobals);
      const outside = () => (excludeGlobals ? undefined : global(name, meaning)) ?? other();
      if (!place) return outside();
      return isJavaScript(place) ? merged(boundName(name, place, meaning, outside)) : other();
    },
  };
}

/**
 * The parser marks a JavaScript file, and `withoutTypeHints` one that it made of a TypeScript file. `isInJavaScriptFile`
 * asks for the file's name instead: the types of the second kind still come from TypeScript.
 */
const isJavaScript = (node: ts.Node): boolean => isJavaScriptSyntax(node.getSourceFile());

/** Whether `node` exports something under a name that the file itself has for it. */
const isLocalExport = (node: ts.Node): node is ts.ExportSpecifier =>
  ts.isExportSpecifier(node) && !node.parent.parent.moduleSpecifier;

/** The names of a CommonJS module's wrapper, which TypeScript gives meanings of their own. */
const WRAPPER_NAMES = /^(?:require|module|exports)$/;

/** What `node` declares or means. */
function symbolAt(node: ts.Identifier, outside: () => ts.Symbol | undefined): ts.Symbol | undefined {
  if (node.flags & NODE_IN_WITH) return undefined;
  const parent = node.parent as BoundNode & { readonly name?: ts.Node };
  if (parent.name === node) return parent.symbol;
  const symbol = boundName(node.text, node, SymbolFlags.Value | SymbolFlags.ExportValue, outside);
  return symbol && symbol.flags & SymbolFlags.ExportValue ? (symbol as BoundSymbol).exportSymbol : symbol;
}

/** `NodeFlags.InWithStatement`, where a name can mean a member. */
const NODE_IN_WITH = (ts.NodeFlags as unknown as Record<"InWithStatement", number>).InWithStatement;

/**
 * Whether `node` declares or uses a variable. It is none as a member, a label, the outer name of an import or export, a
 * part of `N.a` in `import a = N.a` and the key of a pattern.
 */
function isVariable(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.name !== node;
  if (ts.isBindingElement(parent)) return parent.propertyName !== node;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return parent.name === node;
  return !(ts.isMetaProperty(parent) || ts.isQualifiedName(parent) || isLabelName(node));
}
