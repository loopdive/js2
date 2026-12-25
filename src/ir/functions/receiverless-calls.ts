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

/**
 * The declarations of the bindings that some call in `files` calls by name; an import's are its target's. (#9229) Where
 * one is a catch parameter (`catch (e) { e(); }`), also those of the names some `throw` names, and a thrown function.
 */
export function declarationsCalledByName(
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
): ReadonlySet<ts.Node> {
  const called = new Set<ts.Node>();
  const thrown: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    const callee = ts.isCallExpression(node) && skipOuterExpressions(node.expression);
    if (callee && ts.isIdentifier(callee))
      for (const declaration of bindingDeclarations(checker, callee)) called.add(declaration);
    if (ts.isThrowStatement(node)) {
      const value = skipOuterExpressions(node.expression);
      thrown.push(...(ts.isIdentifier(value) ? bindingDeclarations(checker, value) : [value]));
    }
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  if ([...called].some((declaration) => !ts.isSourceFile(declaration) && ts.isCatchClause(declaration.parent)))
    for (const value of thrown) called.add(value);
  return called;
}

function bindingDeclarations(checker: ts.TypeChecker, name: ts.Identifier): readonly ts.Node[] {
  const symbol = identifierValueSymbol(checker, name);
  const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return target?.declarations ?? [];
}

/** Whether a call without a receiver reaches `fn`: at once, by a name, or by a variable it is stored into. */
export function isCalledWithoutReceiver(
  checker: ts.TypeChecker,
  calledByName: ReadonlySet<ts.Node>,
  fn: ts.Node,
): boolean {
  if (calledByName.has(fn)) return true;
  if (!ts.isFunctionExpression(fn)) return false;
  const value = outermostParenthesized(fn);
  const { parent } = value;
  if (ts.isCallExpression(parent)) return parent.expression === value;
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
