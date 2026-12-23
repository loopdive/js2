// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) The names of a file: what is stored in them, where they are used, and which calls reach a function. The file
// counts as the whole program.
import type ts from "typescript";
import { isHoistedVar } from "../../../src/ir/functions/function-hoisting.ts";
import {
  type NamedVariableDeclaration,
  scriptVarReadsFollowInitializer,
} from "../../../src/ir/modules/module-binding-script-var.ts";
import { annexBDeclaringRange, enclosingVarScope } from "../../../src/shared/annexb-block-functions.ts";
import {
  hasDynamicScope,
  type IdentifierWrite,
  identifierValueSymbol,
  identifierWritesOf,
  isBindingSiteName,
  isTypePosition,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../../src/shared/binding-writes.ts";
import {
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceRunsDynamicCode,
} from "../../../src/shared/intrinsic-prototype-writes.ts";
import { isStrictContext } from "../../../src/shared/is-strict-function.ts";
import { isVarDeclarationList } from "../../../src/shared/var-declaration-lists.ts";
import { ts as api } from "../../../src/ts-api.ts";

export type FunctionNode = ts.FunctionLikeDeclaration;
export type Binding = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement;
export type Solved = Binding | FunctionNode;

export const isBinding = (node: ts.Node): node is Binding =>
  api.isVariableDeclaration(node) || api.isParameter(node) || api.isBindingElement(node);

export const isFunction = (node: ts.Node | undefined): node is FunctionNode =>
  node !== undefined && api.isFunctionLike(node) && "body" in node && node.body !== undefined;

/** Written as a method, or stored in a property where it is created. */
function isMethod(fn: FunctionNode): boolean {
  if (!api.isFunctionExpression(fn) && !api.isArrowFunction(fn)) return true;
  const { parent } = outermostParenthesized(fn);
  return (
    api.isPropertyAssignment(parent) ||
    (api.isBinaryExpression(parent) && api.isPropertyAccessExpression(skipOuterExpressions(parent.left)))
  );
}

/** The declarations of a name; the checker counts `f.member = v` in a JavaScript file as one more. */
const declarationsOf = (symbol: ts.Symbol | undefined): readonly ts.Declaration[] =>
  (symbol?.declarations ?? []).filter((node) => isBinding(node) || isFunction(node) || api.isClassLike(node));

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
function isAmbiguous(declarations: readonly ts.Declaration[]): boolean {
  const functions = declarations.filter(api.isFunctionDeclaration);
  return (
    (functions.length > 0 && declarations.length > 1) ||
    declarations.filter(api.isParameter).length > 1 ||
    functions.some((fn) => isBlockFunction(fn) && !isStrictContext(fn))
  );
}

/** Every use, store and returned value of a file, by what it belongs to. */
function collect(source: ts.SourceFile, checker: ts.TypeChecker) {
  const uses = new Map<ts.Symbol, ts.Identifier[]>();
  const stores = new Map<ts.Symbol, IdentifierWrite[]>();
  const returned = new Map<ts.Node, (ts.Expression | undefined)[]>();
  const readsArguments = new Set<ts.Node>();
  const nodes: Solved[] = [];
  /** Every name a member access may spell. */
  const members = new Set<string>();
  /** The parameters, `var`s and functions of each function, by name. */
  const shared = new Map<ts.Node, Map<string, ts.Declaration[]>>();
  const push = <K, V>(map: Map<K, V[]>, key: K | undefined, value: V): void => {
    if (key === undefined) return;
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  const symbolOf = (node: ts.Identifier): ts.Symbol | undefined =>
    api.isExportSpecifier(node.parent)
      ? checker.getExportSpecifierLocalTargetSymbol(node.parent)
      : identifierValueSymbol(checker, node);
  const visit = (node: ts.Node, fn: ts.Node | undefined, own: ts.Node | undefined): void => {
    if (isFunction(node) || (isBinding(node) && !isTypePosition(node))) nodes.push(node);
    if (api.isPropertyAccessExpression(node)) members.add(node.name.text);
    if (api.isStringLiteralLike(node)) members.add(node.text);
    const scope = varScopeOf(node);
    const name = scope && (node as ts.FunctionDeclaration | Binding).name?.getText();
    if (scope && name) {
      if (!shared.has(scope)) shared.set(scope, new Map());
      push(shared.get(scope)!, name, node as ts.Declaration);
    }
    if (api.isIdentifier(node) && !isTypePosition(node)) {
      if (node.text === "arguments" && own) readsArguments.add(own);
      if (!isBindingSiteName(node)) push(uses, symbolOf(node), node);
    }
    if (api.isReturnStatement(node)) push(returned, fn, node.expression);
    for (const write of identifierWritesOf(node)) push(stores, symbolOf(write.target), write);
    if (api.isFunctionLike(node)) {
      fn = node;
      if (!api.isArrowFunction(node)) own = node;
    }
    api.forEachChild(node, (child) => visit(child, fn, own));
  };
  visit(source, undefined, undefined);
  const ambiguous = new Set([...shared.values()].flatMap((names) => [...names.values()].filter(isAmbiguous).flat()));
  return { nodes, uses, stores, returned, readsArguments, members, ambiguous };
}

export function indexSource(source: ts.SourceFile, checker: ts.TypeChecker) {
  const { nodes, uses, stores, returned, readsArguments, members, ambiguous } = collect(source, checker);
  const isScript = !api.isExternalModule(source);

  /** The one declaration of a name that has no other. */
  const onlyDeclaration = (symbol: ts.Symbol | undefined): ts.Declaration | undefined => {
    const [declaration, ...others] = declarationsOf(symbol);
    return declaration && others.length === 0 && !ambiguous.has(declaration) ? declaration : undefined;
  };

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
    if (!declaration.initializer) return true;
    if (!isVarDeclarationList(list) || !api.isIdentifier(declaration.name)) return false;
    return api.findAncestor(declaration, api.isFunctionLike)
      ? isHoistedVar(declaration, checker)
      : !scriptVarReadsFollowInitializer(checker, declaration as NamedVariableDeclaration);
  };

  const isExported = (declaration: ts.Declaration): boolean =>
    (api.getCombinedModifierFlags(declaration) & api.ModifierFlags.Export) !== 0;

  /** The function `node` always is: its declaration, or the initializer of a binding nothing else is stored in. */
  const functionOf = (callee: ts.Expression): FunctionNode | undefined => {
    const node = skipOuterExpressions(callee);
    if (isFunction(node)) return node;
    const symbol = api.isIdentifier(node) ? identifierValueSymbol(checker, node) : undefined;
    const declaration = onlyDeclaration(symbol);
    if (!declaration || hiddenName(declaration)) return undefined;
    const written = stores.get(symbol!) ?? [];
    if (isFunction(declaration)) return written.length === 0 ? declaration : undefined;
    if (!api.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
    const value = skipOuterExpressions(declaration.initializer);
    const isOnlyValue = written.every((write) => write.target === declaration.name);
    return isFunction(value) && isOnlyValue && !startsUndefined(declaration) ? value : undefined;
  };

  /** Every call of `fn`, or why the file does not show them all. */
  const callsOf = (fn: FunctionNode): readonly (ts.CallExpression | ts.NewExpression)[] | string => {
    const holder =
      api.isFunctionDeclaration(fn) || !api.isVariableDeclaration(outermostParenthesized(fn as ts.Expression).parent)
        ? fn
        : (outermostParenthesized(fn as ts.Expression).parent as ts.VariableDeclaration);
    if (!api.isFunctionDeclaration(holder) && !api.isVariableDeclaration(holder))
      return isMethod(fn) ? "parameter of a method" : "parameter of a function that is used as a value";
    const hidden = hiddenName(holder);
    if (hidden) return hidden;
    if (isScript && varScopeOf(holder) === source && members.has(holder.name!.getText()))
      return "parameter of a function that is used as a value";
    if (isExported(holder)) return "parameter of an exported function";
    const names = [holder.name, fn.name].filter((name) => name !== undefined && api.isIdentifier(name));
    const symbols = new Set(names.map((name) => checker.getSymbolAtLocation(name!)));
    const callers: (ts.CallExpression | ts.NewExpression)[] = [];
    for (const symbol of symbols) {
      if (!symbol || onlyDeclaration(symbol) === undefined) return "parameter of a function that is declared twice";
      for (const use of uses.get(symbol) ?? []) {
        const callee = outermostParenthesized(use);
        const call = callee.parent;
        if (!(api.isCallExpression(call) || api.isNewExpression(call)) || call.expression !== callee)
          return "parameter of a function that is used as a value";
        callers.push(call);
      }
    }
    return callers;
  };

  return { nodes, stores, returned, readsArguments, onlyDeclaration, hiddenName, startsUndefined, functionOf, callsOf };
}
