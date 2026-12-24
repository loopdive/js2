// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) The names of a file: what is stored in them, and what code can reach them without spelling them. The file
// counts as the whole program.
import { isHoistedVar } from "../../functions/function-hoisting.js";
import {
  type NamedVariableDeclaration,
  scriptVarReadsFollowInitializer,
} from "../../modules/module-binding-script-var.js";
import { annexBDeclaringRange, enclosingVarScope } from "../../../shared/annexb-block-functions.js";
import {
  hasDynamicScope,
  type IdentifierWrite,
  identifierValueSymbol,
  identifierWritesOf,
  isTypePosition,
  isStoreTarget,
} from "../../../shared/binding-writes.js";
import {
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceRunsDynamicCode,
} from "../../../shared/intrinsic-prototype-writes.js";
import { isStrictContext } from "../../../shared/is-strict-function.js";
import { isVarDeclarationList } from "../../../shared/var-declaration-lists.js";
import { ts } from "../../../ts-api.js";

export type FunctionNode = ts.FunctionLikeDeclaration;
export type Binding = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement;
export type Solved = Binding | FunctionNode;

export const isBinding = (node: ts.Node): node is Binding =>
  ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node);

export const isFunction = (node: ts.Node | undefined): node is FunctionNode =>
  node !== undefined && ts.isFunctionLike(node) && "body" in node && node.body !== undefined;

/** The function or file that `node`, a parameter, a `var` or a function declaration, binds its name in. */
function varScopeOf(node: ts.Node): ts.Node | null {
  if (ts.isFunctionDeclaration(node))
    return isBlockFunction(node) && isStrictContext(node) ? node.parent : enclosingVarScope(node);
  if (!isBinding(node) || !ts.isIdentifier(node.name)) return null;
  const root = ts.isBindingElement(node) ? ts.walkUpBindingElementsAndPatterns(node) : node;
  if (ts.isParameter(root)) return root.parent;
  const isVar = ts.isVariableDeclarationList(root.parent) && isVarDeclarationList(root.parent);
  return isVar ? enclosingVarScope(root) : null;
}

const isBlockFunction = (fn: ts.FunctionDeclaration): boolean => annexBDeclaringRange(fn) !== null;

/**
 * Whether declarations of one name in one function are one binding at run time but not one symbol of the checker: a
 * function next to anything else, or two parameters. In sloppy code the function of a block is such a pair by itself.
 */
function isAmbiguous(declarations: readonly ts.Declaration[]): boolean {
  const functions = declarations.filter(ts.isFunctionDeclaration);
  return (
    (functions.length > 0 && declarations.length > 1) ||
    declarations.filter(ts.isParameter).length > 1 ||
    functions.some((fn) => isBlockFunction(fn) && !isStrictContext(fn))
  );
}

/** Every declaration and store of a file. */
function collect(source: ts.SourceFile, checker: ts.TypeChecker) {
  const stores = new Map<ts.Symbol, IdentifierWrite[]>();
  /** The functions whose parameters may change through `arguments`. */
  const aliased = new Set<ts.Node>();
  const nodes: Solved[] = [];
  const declarations: ts.NamedDeclaration[] = [];
  /** Every name a member access may spell. */
  const members = new Set<string>();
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
    if (isBinding(node) || isFunction(node) || ts.isClassLike(node)) declarations.push(node);
    if (ts.isPropertyAccessExpression(node)) members.add(node.name.text);
    if (ts.isStringLiteralLike(node)) members.add(node.text);
    if (ts.isExportSpecifier(node) || ts.isExportAssignment(node) || isExported(node)) hasExports = true;
    const scope = varScopeOf(node);
    const name = scope && (node as ts.FunctionDeclaration | Binding).name?.getText();
    if (scope && name) {
      if (!shared.has(scope)) shared.set(scope, new Map());
      push(shared.get(scope)!, name, node as ts.Declaration);
    }
    if (
      ts.isIdentifier(node) &&
      node.text === "arguments" &&
      own &&
      !isStrictContext(own) &&
      !isTypePosition(node) &&
      mayWriteArguments(node)
    )
      aliased.add(own);
    for (const write of identifierWritesOf(node)) {
      const symbol = identifierValueSymbol(checker, write.target);
      if (symbol) push(stores, symbol, write);
    }
    if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) own = node;
    ts.forEachChild(node, (child) => visit(child, own));
  };
  visit(source, undefined);
  const ambiguous = new Set([...shared.values()].flatMap((names) => [...names.values()].filter(isAmbiguous).flat()));
  return { nodes, declarations, stores, members, ambiguous, aliased, hasExports };
}

export const hasModifier = (node: ts.Node, flag: ts.ModifierFlags): boolean =>
  (ts.canHaveModifiers(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node)) &&
  (ts.getCombinedModifierFlags(node as ts.Declaration) & flag) !== 0;

const isExported = (node: ts.Node): boolean => hasModifier(node, ts.ModifierFlags.Export);

const isScope = (node: ts.Node): boolean =>
  ts.isBlock(node) || ts.isCaseBlock(node) || ts.isFunctionLike(node) || ts.isIterationStatement(node, false);

/** Anything but a read of `arguments`, or passing it on with `call` or `apply`. */
function mayWriteArguments(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return isStoreTarget(parent);
  if (ts.isElementAccessExpression(parent) && parent.expression === node) return isStoreTarget(parent);
  const callee = ts.isCallExpression(parent) ? parent.expression : undefined;
  return !(callee && ts.isPropertyAccessExpression(callee) && /^(call|apply)$/.test(callee.name.text));
}

export function indexSource(source: ts.SourceFile, checker: ts.TypeChecker) {
  const { ambiguous, ...index } = collect(source, checker);
  const isScript = !ts.isExternalModule(source);
  /** Code can reach a name, or run a function, that the file does not spell out there. */
  const isDynamic =
    hasDynamicScope(source) || (isScript && sourceRunsDynamicCode(source)) || index.members.has("caller");

  /** Why code that does not spell the name may read or write it, if it may. */
  const hiddenName = (declaration: ts.Declaration): string | undefined => {
    if (ambiguous.has(declaration)) return "name that is declared twice";
    const reason = "name that code the file does not spell out can reach";
    if (hasDynamicScope(source)) return reason;
    if (!isScript || ts.findAncestor(declaration.parent, ts.isFunctionLike)) return undefined;
    if (sourceRunsDynamicCode(source)) return reason;
    // A `var` or a function of a script is also a property of the global object.
    const name = varScopeOf(declaration) === source && (declaration as ts.NamedDeclaration).name?.getText();
    if (!name) return undefined;
    const isReached =
      sourceMayWriteGlobalObject(source) || sourceMayWriteBindingUnseen(source, name, { memberWritesOnly: true });
    return isReached ? reason : undefined;
  };

  /** A `var` that code may read before its first store. */
  const startsUndefined = (declaration: ts.VariableDeclaration): boolean => {
    const list = declaration.parent;
    if (!ts.isVariableDeclarationList(list)) return false;
    if (ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent)) return isVarDeclarationList(list);
    if (!declaration.initializer) return true;
    if (!isVarDeclarationList(list) || !ts.isIdentifier(declaration.name)) return false;
    return ts.findAncestor(declaration, ts.isFunctionLike)
      ? isHoistedVar(declaration, checker)
      : !scriptVarReadsFollowInitializer(checker, declaration as NamedVariableDeclaration);
  };

  /** Whether code outside the file, or code that does not spell the name, may take its value. */
  const isReachedOutside = (declaration: ts.Declaration): boolean =>
    isExported(declaration) ||
    (isScript &&
      varScopeOf(declaration) === source &&
      index.members.has((declaration as ts.NamedDeclaration).name!.getText()));

  /** Other files import the name. */
  const isExportedName = (declaration: ts.Declaration): boolean => !isScript && isExported(declaration);

  const isAtTop = (declaration: ts.Declaration): boolean =>
    varScopeOf(declaration) === source || !ts.findAncestor(declaration.parent, isScope);

  return { ...index, isExported: isExportedName, isAtTop, isDynamic, hiddenName, startsUndefined, isReachedOutside };
}
