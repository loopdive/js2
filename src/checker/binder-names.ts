// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9750) What a name in a JavaScript file means, or (#9962) in a TypeScript file without its types, found in the tables
 * that TypeScript's binder leaves at the nodes: a scope's `locals`, a module's `exports` and a declaration's `symbol`. A
 * name that no scope of the file declares is a global (`global-names.ts`), `arguments`, `undefined` or `globalThis`, or
 * the `require`, `module` and `exports` of a CommonJS file, whichever of these a scope does not declare (#9867).
 */
import { isLabelName } from "../shared/identifier-positions.js";
import { ts } from "../ts-api.js";
import { type GlobalNames, globalNames } from "./global-names.js";
import { newSymbol } from "./symbols.js";
import type { CommonJsFile } from "./private-script-names.js";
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
export const ANY_MEANING = SymbolFlags.Value | SymbolFlags.Type | SymbolFlags.Namespace;
const isFile = (node: BoundNode): node is BoundFile => ts.isSourceFile(node);
const nameOf = (scope: BoundNode): string | undefined =>
  ts.isFunctionExpression(scope) || ts.isClassExpression(scope) ? scope.name?.text : undefined;

/** The object of a function's arguments. Outside of a function the name is an ordinary one. */
const ARGUMENTS = newSymbol(SymbolFlags.Property, "arguments");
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
    if (name === "arguments" && hasArguments(scope)) return meaning & ARGUMENTS.flags ? ARGUMENTS : undefined;
    if (nameOf(scope) === name && scope.symbol && scope.symbol.flags & meaning) return scope.symbol;
  }
  return outside();
}

/** What the scopes around `place` declare, the nearest declaration of each name. A script declares globals. */
function declaredAround(place: ts.Node): ReadonlyMap<string, ts.Symbol> {
  const found = new Map<string, ts.Symbol>();
  const add = (key: string, symbol: ts.Symbol): unknown => found.has(key) || found.set(key, symbol);
  for (let scope = place as BoundNode | undefined; scope; scope = scope.parent) {
    if (isFile(scope) && !ts.isExternalModule(scope) && !scope.commonJsModuleIndicator) break;
    scope.locals?.forEach((symbol, key) => add(key, symbol));
    if (hasMembersInScope(scope)) scope.symbol?.exports?.forEach((symbol, key) => add(key as string, symbol));
    if (nameOf(scope) !== undefined && scope.symbol) add(scope.symbol.escapedName as string, scope.symbol);
  }
  return found;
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

/** What the names in the files of `program` mean, which are bound. */
export interface BoundNames {
  /** The one symbol for all of a variable's declarations, whichever question it answers. */
  readonly merged: GlobalNames["merged"];
  /** What declares the names that code at `place` may use, the globals of the library and of the program included. */
  readonly around: ts.TypeChecker["getSymbolsInScope"];
  /** What `name` means at `place`, or everywhere. */
  readonly named: (
    name: string,
    place: ts.Node | undefined,
    meaning: ts.SymbolFlags,
    excludeGlobals?: boolean,
  ) => ts.Symbol | undefined;
  /** What `node` declares, or the variable that it means. */
  readonly at: (node: ts.Identifier) => ts.Symbol | undefined;
}

export function boundNames(program: Pick<SourceProgram, "getSourceFiles">): BoundNames {
  const globals = globalNames(program);
  const merged = (symbol: ts.Symbol | undefined) => symbol && globals.merged(symbol);
  const global = (name: string, meaning: ts.SymbolFlags): ts.Symbol | undefined => {
    const symbol = WITHOUT_DECLARATION.get(name) ?? globals.named(ts.escapeLeadingUnderscores(name) as string);
    return symbol && symbol.flags & meaning ? symbol : undefined;
  };
  return {
    merged: globals.merged,
    around: (place, meaning) => {
      const declared = declaredAround(place);
      const others = globals.all().filter(({ escapedName }) => !declared.has(escapedName as string));
      return [...declared.values(), ...others].filter(({ flags }) => flags & (meaning | SymbolFlags.ExportValue));
    },
    named: (name, place, meaning, excludeGlobals) => {
      const outside = () => (excludeGlobals ? undefined : global(name, meaning));
      return place ? merged(boundName(name, place, meaning, () => ofWrapper(name, place) ?? outside())) : outside();
    },
    at: (node) => merged(symbolAt(node, () => ofWrapper(node.text, node) ?? global(node.text, SymbolFlags.Value))),
  };
}

const REQUIRE = newSymbol(SymbolFlags.Property, "require");
/** Names that the language gives a meaning. */
const WITHOUT_DECLARATION: ReadonlyMap<string, ts.Symbol> = new Map(
  (
    [
      ["undefined", SymbolFlags.Property],
      ["globalThis", SymbolFlags.Module],
    ] as const
  ).map(([name, flags]) => [name, newSymbol(flags, name)]),
);

/** The `require` or `exports` of a CommonJS file. The binder declares its `module`. */
function ofWrapper(name: string, place: ts.Node): ts.Symbol | undefined {
  const file = place.getSourceFile() as BoundFile;
  if (!file.commonJsModuleIndicator) return undefined;
  return name === "exports" ? file.symbol : name === "require" ? REQUIRE : undefined;
}

/** What an assignment to a member of `node` declares, as `exports.a = 1` does. */
function assignedMember({ parent: member }: BoundNode): ts.Symbol | undefined {
  return ts.isBinaryExpression(member.parent) ? (member.symbol ?? (member.parent as BoundNode).symbol) : undefined;
}

/** What `node` declares or means, a variable before a type, which only `export default name` can mean here. */
function symbolAt(node: ts.Identifier, outside: () => ts.Symbol | undefined): ts.Symbol | undefined {
  if (node.flags & NODE_IN_WITH) return undefined;
  const parent = node.parent as BoundNode & { readonly name?: ts.Node };
  if (parent.name === node) return parent.symbol;
  const type = () =>
    ts.isExportAssignment(parent) ? boundName(node.text, node, ANY_MEANING, () => undefined) : undefined;
  const symbol: BoundSymbol | undefined =
    boundName(node.text, node, SymbolFlags.Value | SymbolFlags.ExportValue, outside) ?? type();
  const isWrapper = symbol && (symbol.flags & SymbolFlags.ModuleExports || symbol === ofWrapper("exports", node));
  return (isWrapper && assignedMember(node as BoundNode)) || (symbol?.exportSymbol ?? symbol);
}

/** `NodeFlags.InWithStatement`, where a name can mean a member. */
const NODE_IN_WITH = (ts.NodeFlags as unknown as Record<"InWithStatement", number>).InWithStatement;

/**
 * Whether `node` declares or uses a variable. It is none as a member, a label, the outer name of an import or export, a
 * part of `N.a` in `import a = N.a` and the key of a pattern.
 */
export function isVariable(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.name !== node;
  if (ts.isBindingElement(parent)) return parent.propertyName !== node;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return parent.name === node;
  return !(ts.isMetaProperty(parent) || ts.isQualifiedName(parent) || isLabelName(node));
}
