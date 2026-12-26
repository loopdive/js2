// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) The names of a file: what is stored in them, and what code can reach them without spelling them. The files
// that are indexed together count as the whole program.
import type ts from "typescript";
import { isHoistedVar } from "../../functions/function-hoisting.js";
import { annexBDeclaringRange, enclosingVarScope } from "../../../shared/annexb-block-functions.js";
import {
  hasDynamicScope,
  type IdentifierWrite,
  identifierValueSymbol,
  identifierWritesOf,
  isTypePosition,
  isStoreTarget,
} from "../../../shared/binding-writes.js";
import { sourceRunsDynamicCode } from "../../../shared/intrinsic-prototype-writes.js";
import { isStrictContext } from "../../../shared/is-strict-function.js";
import { isVarDeclarationList } from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import { AFTER_THE_FILE, BEFORE_THE_FILE } from "./clock.js";
import { isStoredBeforeRead } from "./first-store.js";
import type { ProgramModules } from "./program-modules.js";
import { runsInOrder, statementAtTop } from "./start-up.js";
import { storeWhereMissing } from "./store-where-missing.js";

export type FunctionNode = ts.FunctionLikeDeclaration;
export type Binding = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement;
export type Solved = Binding | FunctionNode;

export const isBinding = (node: ts.Node): node is Binding =>
  api.isVariableDeclaration(node) || api.isParameter(node) || api.isBindingElement(node);

export const isFunction = (node: ts.Node | undefined): node is FunctionNode =>
  node !== undefined && api.isFunctionLike(node) && "body" in node && node.body !== undefined;

/** The function or file that `node`, a parameter, a `var` or a function declaration, binds its name in. */
function varScopeOf(node: ts.Node, isScript: boolean): ts.Node | null {
  if (api.isFunctionDeclaration(node))
    return isBlockFunction(node) && isStrictContext(node, !isScript) ? node.parent : enclosingVarScope(node);
  if (!isBinding(node) || !api.isIdentifier(node.name)) return null;
  const root = api.isBindingElement(node) ? api.walkUpBindingElementsAndPatterns(node) : node;
  if (api.isParameter(root)) return root.parent;
  const isVar = api.isVariableDeclarationList(root.parent) && isVarDeclarationList(root.parent);
  return isVar ? enclosingVarScope(root) : null;
}

const isBlockFunction = (fn: ts.FunctionDeclaration): boolean => annexBDeclaringRange(fn) !== null;

/**
 * Whether declarations of one name in one function are one binding at run time but not one symbol of the checker: a
 * function next to anything else, or two parameters. In sloppy code the function of a block is such a pair by itself.
 */
function isAmbiguous(declarations: readonly ts.Declaration[], isScript: boolean): boolean {
  const functions = declarations.filter(api.isFunctionDeclaration);
  return (
    (functions.length > 0 && declarations.length > 1) ||
    declarations.filter(api.isParameter).length > 1 ||
    functions.some((fn) => isBlockFunction(fn) && !isStrictContext(fn, !isScript))
  );
}

/** Every declaration and store of a file. */
function collect(source: ts.SourceFile, checker: ts.TypeChecker, isScript: boolean) {
  const stores = new Map<ts.Symbol, IdentifierWrite[]>();
  /** The identifiers of each name. */
  const mentions = new Map<string, ts.Identifier[]>();
  /** The functions whose parameters may change through `arguments`. */
  const aliased = new Set<ts.Node>();
  const writes: IdentifierWrite[] = [];
  const nodes: Solved[] = [];
  const declarations: ts.NamedDeclaration[] = [];
  /** Some access may spell `f.caller`, which gives the function that called `f`. */
  let readsCaller = false;
  /** The parameters, `var`s and functions of each function, by name. */
  const shared = new Map<ts.Node, Map<string, ts.Declaration[]>>();
  let hasExports = false;
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  const visit = (node: ts.Node, own: ts.Node | undefined): void => {
    if (isFunction(node) || (isBinding(node) && !isTypePosition(node))) nodes.push(node);
    if (isBinding(node) || isFunction(node) || api.isClassLike(node)) declarations.push(node);
    if (api.isPropertyAccessExpression(node) && node.name.text === "caller") readsCaller = true;
    if (api.isStringLiteralLike(node) && node.text === "caller") readsCaller = true;
    if (api.isExportSpecifier(node) || api.isExportAssignment(node) || isExported(node)) hasExports = true;
    if (api.isIdentifier(node)) push(mentions, node.text, node);
    const scope = varScopeOf(node, isScript);
    const name = scope && (node as ts.FunctionDeclaration | Binding).name;
    // Not its source text: a function that the compiler adds stands at the place of another (#9018).
    if (scope && name && api.isIdentifier(name)) {
      if (!shared.has(scope)) shared.set(scope, new Map());
      push(shared.get(scope)!, name.text, node as ts.Declaration);
    }
    if (
      api.isIdentifier(node) &&
      node.text === "arguments" &&
      own &&
      !isStrictContext(own, !isScript) &&
      !isTypePosition(node) &&
      mayWriteArguments(node)
    )
      aliased.add(own);
    writes.push(...identifierWritesOf(node));
    if (api.isFunctionLike(node) && !api.isArrowFunction(node)) own = node;
    api.forEachChild(node, (child) => visit(child, own));
  };
  visit(source, undefined);
  nodes.filter(api.isFunctionDeclaration).forEach((node) => settleSymbol(node, checker));
  for (const write of writes) {
    const symbol = identifierValueSymbol(checker, write.target);
    if (symbol) push(stores, symbol, write);
  }
  const declared = [...shared.values()].flatMap((names) => [...names.values()]);
  const ambiguous = new Set(declared.filter((each) => isAmbiguous(each, isScript)).flat());
  return { nodes, declarations, stores, mentions, readsCaller, ambiguous, aliased, hasExports };
}

/**
 * (#9646) Once the checker knows the type of a function with a store like `F.prototype = {}`, it answers another symbol
 * for the name than before, so that has to happen before anything keeps one.
 */
function settleSymbol({ name }: ts.FunctionDeclaration, checker: ts.TypeChecker): void {
  const symbol = name && checker.getSymbolAtLocation(name);
  if (symbol?.exports?.size) checker.getTypeOfSymbol(symbol);
}

export const hasModifier = (node: ts.Node, flag: ts.ModifierFlags): boolean =>
  api.canHaveModifiers(node) && (api.getCombinedModifierFlags(node as ts.Declaration) & flag) !== 0;

/** The `export` of a variable stands at its statement, so `hasModifier` does not see it. */
const isExported = (node: ts.Node): boolean =>
  (api.getCombinedModifierFlags(node as ts.Declaration) & api.ModifierFlags.Export) !== 0;

const isScope = (node: ts.Node): boolean =>
  api.isBlock(node) || api.isCaseBlock(node) || api.isFunctionLike(node) || api.isIterationStatement(node, false);

/** Anything but a read of `arguments`, or passing it on with `call` or `apply`. */
function mayWriteArguments(node: ts.Identifier): boolean {
  const { parent } = node;
  if (api.isPropertyAccessExpression(parent)) return isStoreTarget(parent);
  if (api.isElementAccessExpression(parent) && parent.expression === node) return isStoreTarget(parent);
  const callee = api.isCallExpression(parent) ? parent.expression : undefined;
  return !(callee && api.isPropertyAccessExpression(callee) && /^(call|apply)$/.test(callee.name.text));
}

/** A start-up statement declares the `var`, which holds its value or an earlier one after that. */
export function isStoredByTopStatement(variable: ts.VariableDeclaration): boolean {
  const statement = variable.parent.parent;
  if (api.isVariableStatement(statement) && runsInOrder(statement.parent)) return true;
  const at = statementAtTop(variable);
  return at !== undefined && storeWhereMissing(at)?.target === variable.name;
}

function indexSource(source: ts.SourceFile, checker: ts.TypeChecker, isScript: boolean, isAudit = false) {
  const { ambiguous, ...index } = collect(source, checker, isScript);
  /** Code can reach a name, or run a function, that the file does not spell out there. */
  const isDynamic =
    hasDynamicScope(source) || (isScript && !isAudit && sourceRunsDynamicCode(source)) || index.readsCaller;

  /** Why code that does not spell the name may read or write it, if it may. */
  const hiddenName = (declaration: ts.Declaration): string | undefined => {
    if (ambiguous.has(declaration)) return "name that is declared twice";
    const reason = "name that code the file does not spell out can reach";
    if (hasDynamicScope(source)) return reason;
    if (!isScript || api.findAncestor(declaration.parent, api.isFunctionLike)) return undefined;
    return sourceRunsDynamicCode(source) ? reason : undefined;
  };

  /** (#9045) Whether it is a `var` or a function at the top of a script, which the global object has as a property. */
  const isGlobalProperty = (declaration: ts.Declaration): boolean =>
    isScript && varScopeOf(declaration, isScript) === source;

  /** A `var` that code may read before its first store. */
  const startsUndefined = (declaration: ts.VariableDeclaration): boolean => {
    const list = declaration.parent;
    if (!api.isVariableDeclarationList(list)) return false;
    if (api.isForInStatement(list.parent) || api.isForOfStatement(list.parent)) return isVarDeclarationList(list);
    if (!declaration.initializer)
      return !isStoredBeforeRead(declaration, index.mentions.get(declaration.name.getText()) ?? [], checker);
    if (!isVarDeclarationList(list) || isStoredByTopStatement(declaration)) return false;
    return api.isIdentifier(declaration.name) && api.findAncestor(declaration, api.isFunctionLike)
      ? isHoistedVar(declaration, checker)
      : true;
  };

  const isAtTop = (declaration: ts.Declaration): boolean =>
    varScopeOf(declaration, isScript) === source || !api.findAncestor(declaration.parent, isScope);

  return { ...index, isAtTop, isGlobalProperty, isDynamic, hiddenName, startsUndefined };
}

/** (#9165) The same for all files of a program. With `isAudit`, code that a text gives is reported by itself, and does not count. */
export function indexSources(
  entry: ts.SourceFile,
  checker: ts.TypeChecker,
  isScript: boolean,
  modules: ProgramModules,
  isAudit = false,
) {
  const { sources, isEntryLast } = modules;
  const bySource = new Map([...sources].map((source) => [source, indexSource(source, checker, isScript, isAudit)]));
  const all = [...bySource.values()];
  const indexOf = (node: ts.Node) => bySource.get(node.getSourceFile())!;
  const isOfEntry = (node: ts.Node): boolean => node.getSourceFile() === entry;
  return {
    nodes: all.flatMap(({ nodes }) => nodes),
    declarations: all.flatMap(({ declarations }) => declarations),
    stores: new Map(all.flatMap(({ stores }) => [...stores])),
    aliased: new Set(all.flatMap(({ aliased }) => [...aliased])),
    hasExports: all.some(({ hasExports }) => hasExports),
    isDynamic: all.some(({ isDynamic }) => isDynamic),
    isAtTop: (declaration: ts.Declaration): boolean => indexOf(declaration).isAtTop(declaration),
    isGlobalProperty: (declaration: ts.Declaration): boolean => indexOf(declaration).isGlobalProperty(declaration),
    hiddenName: (declaration: ts.Declaration): string | undefined => indexOf(declaration).hiddenName(declaration),
    startsUndefined: (variable: ts.VariableDeclaration): boolean => indexOf(variable).startsUndefined(variable),
    /** Code gets it that does not import it by its name. */
    isExported: (declaration: ts.Declaration): boolean =>
      isOfEntry(declaration) ? isExported(declaration) : modules.isHandedOut(declaration),
    /** Other code gets an export of the entry once the program has run; one of another module before that. */
    exportedSince: (at: ts.Node): number => (isOfEntry(at) && isEntryLast ? AFTER_THE_FILE : BEFORE_THE_FILE),
  };
}
