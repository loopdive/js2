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

type Call = ts.CallExpression | ts.NewExpression;
const isCall = (node: ts.Node): node is Call => ts.isCallExpression(node) || ts.isNewExpression(node);

/** The declarations of the bindings whose bare names are among the `operands` of the calls in `files`. */
function declarationsNamedIn(
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
  operands: (call: Call) => readonly ts.Expression[],
): ReadonlySet<ts.Node> {
  const named = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    for (const operand of isCall(node) ? operands(node).map(skipOuterExpressions) : [])
      if (ts.isIdentifier(operand))
        for (const declaration of bindingDeclarations(checker, operand)) named.add(declaration);
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return named;
}

/** The declarations of the bindings that some call in `files` calls by name; an import's are its target's. */
export const declarationsCalledByName = (checker: ts.TypeChecker, files: readonly ts.SourceFile[]) =>
  declarationsNamedIn(checker, files, (call) => (ts.isCallExpression(call) ? [call.expression] : []));

/**
 * (#9214) The declarations of the bindings that some call in `files` passes as an argument: whoever receives the value
 * may call it by a name of its own, as `[1].some(f)` does.
 */
export const declarationsPassedByName = (checker: ts.TypeChecker, files: readonly ts.SourceFile[]) =>
  declarationsNamedIn(checker, files, (call) => call.arguments ?? []);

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
