// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8813) The calls that pass no receiver (§13.3.6.1 EvaluateCall): by a bare name (`f()`), or at once
 * (`(function () { … })()`). OrdinaryCallBindThis (§10.2.1.2) binds `this` to the global object there in sloppy code,
 * and to `undefined` in strict code.
 */
import { readsAmbientThisGlobal } from "../../shared/body-references-own-this.js";
import {
  hasDynamicScope,
  identifierValueSymbol,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

const isCall = (node: ts.Node): node is ts.CallExpression | ts.NewExpression =>
  ts.isCallExpression(node) || ts.isNewExpression(node);

/** The declarations of the binding `value` names. */
function declarationsOf(checker: ts.TypeChecker, value: ts.Expression): readonly ts.Node[] {
  const operand = skipOuterExpressions(value);
  return ts.isIdentifier(operand) ? bindingDeclarations(checker, operand) : [];
}

/** What `found` answers for each node of `files`. */
function collect(files: readonly ts.SourceFile[], found: (node: ts.Node) => readonly ts.Node[]): Set<ts.Node> {
  const nodes = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    for (const each of found(node)) nodes.add(each);
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return nodes;
}

/**
 * The declarations of the bindings that some call in `files` calls by name; an import's are its target's. (#9229) Where
 * one is a catch parameter (`catch (e) { e(); }`), also those of the names some `throw` names, and a thrown function.
 */
export function declarationsCalledByName(
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
): ReadonlySet<ts.Node> {
  const called = collect(files, (node) => (ts.isCallExpression(node) ? declarationsOf(checker, node.expression) : []));
  if (![...called].some((declaration) => !ts.isSourceFile(declaration) && ts.isCatchClause(declaration.parent)))
    return called;
  const thrown = collect(files, (node) => {
    if (!ts.isThrowStatement(node)) return [];
    const value = skipOuterExpressions(node.expression);
    return ts.isIdentifier(value) ? bindingDeclarations(checker, value) : [value];
  });
  return new Set([...called, ...thrown]);
}

/**
 * (#9214) The declarations of the bindings that some call in `files` passes as an argument: whoever receives the value
 * may call it by a name of its own, as `[1].some(f)` does.
 */
export const declarationsPassedByName = (checker: ts.TypeChecker, files: readonly ts.SourceFile[]) =>
  collect(files, (node) => (isCall(node) ? (node.arguments ?? []) : []).flatMap((arg) => declarationsOf(checker, arg)));

function bindingDeclarations(checker: ts.TypeChecker, name: ts.Identifier): readonly ts.Node[] {
  const symbol = identifierValueSymbol(checker, name);
  const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return target?.declarations ?? [];
}

/**
 * Whether a call without a receiver may reach `fn`: at once, as an argument of a call, or by a binding of `calledByName`
 * (its own, or that of a variable it is stored into).
 */
export function isCalledWithoutReceiver(
  checker: ts.TypeChecker,
  calledByName: ReadonlySet<ts.Node>,
  fn: ts.Node,
): boolean {
  if (calledByName.has(fn)) return true;
  if (!ts.isFunctionExpression(fn)) return false;
  const value = outermostParenthesized(fn);
  const { parent } = value;
  if (isCall(parent)) return ts.isCallExpression(parent) || parent.expression !== value;
  if (ts.isVariableDeclaration(parent)) return calledByName.has(parent);
  return (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === value &&
    ts.isIdentifier(parent.left) &&
    bindingDeclarations(checker, parent.left).some((declaration) => calledByName.has(declaration))
  );
}

/**
 * Whether `this` in the module declaration `fn`, which has no function value, is `undefined` whoever calls it: only
 * direct calls reach it, and its code is strict. A direct eval's text would read a binding of `this`, which it has not.
 */
export function hasUndefinedReceiver(fn: ts.Node, strict: boolean): boolean {
  return (
    strict &&
    ts.isFunctionDeclaration(fn) &&
    ts.isSourceFile(fn.parent) &&
    ts.isExternalModule(fn.parent) &&
    readsAmbientThisGlobal(fn) &&
    !hasDynamicScope(fn)
  );
}
