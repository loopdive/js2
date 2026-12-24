// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) The names of a file: what is stored in them, and what code can reach them without spelling them. The file
// counts as the whole program.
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
import {
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceRunsDynamicCode,
} from "../../../shared/intrinsic-prototype-writes.js";
import { isStrictContext } from "../../../shared/is-strict-function.js";
import { isTopLevelStatementDeclaration, isVarDeclarationList } from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import { topStatementOf } from "./clock.js";
import { isStoredBeforeRead } from "./first-store.js";
import { storeWhereMissing } from "./store-where-missing.js";

export type FunctionNode = ts.FunctionLikeDeclaration;
export type Binding = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement;
export type Solved = Binding | FunctionNode;

export const isBinding = (node: ts.Node): node is Binding =>
  api.isVariableDeclaration(node) || api.isParameter(node) || api.isBindingElement(node);

export const isFunction = (node: ts.Node | undefined): node is FunctionNode =>
  node !== undefined && api.isFunctionLike(node) && "body" in node && node.body !== undefined;

/** The function or file that `node`, a parameter, a `var` or a function declaration, binds its name in. */
function varScopeOf(node: ts.Node): ts.Node | null {
  if (api.isFunctionDeclaration(node))
    return isBlockFunction(node) && isStrictContext(node) ? node.parent : enclosingVarScope(node);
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
function isAmbiguous(declarations: readonly ts.Declaration[], inferModuleStrict: boolean): boolean {
  const functions = declarations.filter(api.isFunctionDeclaration);
  return (
    (functions.length > 0 && declarations.length > 1) ||
    declarations.filter(api.isParameter).length > 1 ||
    functions.some((fn) => isBlockFunction(fn) && !isStrictContext(fn, inferModuleStrict))
  );
}

/** Every declaration and store of a file. */
function collect(source: ts.SourceFile, checker: ts.TypeChecker, inferModuleStrict: boolean) {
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
    if (isBinding(node) || isFunction(node) || api.isClassLike(node)) declarations.push(node);
    if (api.isPropertyAccessExpression(node)) members.add(node.name.text);
    if (api.isStringLiteralLike(node)) members.add(node.text);
    if (api.isExportSpecifier(node) || api.isExportAssignment(node) || isExported(node)) hasExports = true;
    const scope = varScopeOf(node);
    const name = scope && (node as ts.FunctionDeclaration | Binding).name?.getText();
    if (scope && name) {
      if (!shared.has(scope)) shared.set(scope, new Map());
      push(shared.get(scope)!, name, node as ts.Declaration);
    }
    if (
      api.isIdentifier(node) &&
      node.text === "arguments" &&
      own &&
      !isStrictContext(own, inferModuleStrict) &&
      !isTypePosition(node) &&
      mayWriteArguments(node)
    )
      aliased.add(own);
    for (const write of identifierWritesOf(node)) {
      const symbol = identifierValueSymbol(checker, write.target);
      if (symbol) push(stores, symbol, write);
    }
    if (api.isFunctionLike(node) && !api.isArrowFunction(node)) own = node;
    api.forEachChild(node, (child) => visit(child, own));
  };
  visit(source, undefined);
  const declared = [...shared.values()].flatMap((names) => [...names.values()]);
  const ambiguous = new Set(declared.filter((each) => isAmbiguous(each, inferModuleStrict)).flat());
  return { nodes, declarations, stores, members, ambiguous, aliased, hasExports };
}

export const hasModifier = (node: ts.Node, flag: ts.ModifierFlags): boolean =>
  api.canHaveModifiers(node) && (api.getCombinedModifierFlags(node as ts.Declaration) & flag) !== 0;

const isExported = (node: ts.Node): boolean => hasModifier(node, api.ModifierFlags.Export);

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

/** A statement at the top of the file declares the `var`, which holds its value or an earlier one after that. */
export function isStoredByTopStatement(variable: ts.VariableDeclaration): boolean {
  return (
    isTopLevelStatementDeclaration(variable) || storeWhereMissing(topStatementOf(variable))?.target === variable.name
  );
}

/** Whether statements of the file import others. */
export const importsFiles = ({ statements }: ts.SourceFile): boolean =>
  statements.some(
    (each) => api.isImportDeclaration(each) || (api.isExportDeclaration(each) && each.moduleSpecifier !== undefined),
  );

export function indexSource(source: ts.SourceFile, checker: ts.TypeChecker, inferModuleStrict: boolean) {
  const { ambiguous, ...index } = collect(source, checker, inferModuleStrict);
  const isScript = !api.isExternalModule(source);
  /** Code can reach a name, or run a function, that the file does not spell out there. */
  const isDynamic =
    hasDynamicScope(source) || (isScript && sourceRunsDynamicCode(source)) || index.members.has("caller");

  /** Why code that does not spell the name may read or write it, if it may. */
  const hiddenName = (declaration: ts.Declaration): string | undefined => {
    if (ambiguous.has(declaration)) return "name that is declared twice";
    const reason = "name that code the file does not spell out can reach";
    if (hasDynamicScope(source)) return reason;
    if (!isScript || api.findAncestor(declaration.parent, api.isFunctionLike)) return undefined;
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
    if (!api.isVariableDeclarationList(list)) return false;
    if (api.isForInStatement(list.parent) || api.isForOfStatement(list.parent)) return isVarDeclarationList(list);
    if (!declaration.initializer) return !isStoredBeforeRead(declaration, checker);
    if (!isVarDeclarationList(list)) return false;
    return api.isIdentifier(declaration.name) && api.findAncestor(declaration, api.isFunctionLike)
      ? isHoistedVar(declaration, checker)
      : !isStoredByTopStatement(declaration);
  };

  /** Other code gets it once the file has run; a file that imports others may be in a cycle with them. */
  const isOnlyExported = (declaration: ts.Declaration): boolean => isExported(declaration) && !importsFiles(source);

  /** Whether code outside the file, or code that does not spell the name, may take its value. */
  const isReachedOutside = (declaration: ts.Declaration): boolean =>
    isExported(declaration) ||
    (isScript &&
      varScopeOf(declaration) === source &&
      index.members.has((declaration as ts.NamedDeclaration).name!.getText()));

  const isAtTop = (declaration: ts.Declaration): boolean =>
    varScopeOf(declaration) === source || !api.findAncestor(declaration.parent, isScope);

  return { ...index, isAtTop, isDynamic, hiddenName, startsUndefined, isReachedOutside, isOnlyExported };
}
