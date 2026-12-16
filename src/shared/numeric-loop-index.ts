// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forEachChild, ts } from "../ts-api.js";
import { hasDynamicScope, isBindingSiteName, isNonReferenceName, occurrenceIsWriteTarget } from "./binding-writes.js";
import { isReceiverBindingFunction } from "./body-references-own-this.js";
// Each declaration is checked in its own function or as one for-loop's counter. Reuse its scope scan
// across reads of that same counter, e.g. when many element accesses index the same large function.
const otherWrite = new WeakMap<ts.Identifier, boolean>();
// A second declaration or assignment, even in a nested scope, invalidates a syntactic binding proof.
export function hasOtherBindingOrWrite(scope: ts.Node, id: ts.Identifier, increment?: ts.Expression): boolean {
  const known = otherWrite.get(id);
  if (known !== undefined) return known;
  const visit = (n: ts.Node): boolean | undefined =>
    (ts.isIdentifier(n) &&
      n !== id &&
      n.text === id.text &&
      (isBindingSiteName(n) || (n.parent !== increment && !isNonReferenceName(n) && occurrenceIsWriteTarget(n)))) ||
    forEachChild(n, visit);
  const result = hasDynamicScope(scope) || !!visit(scope);
  otherWrite.set(id, result);
  return result;
}

// A local numeric for-counter cannot spell an intrinsic property name. Unproven computed keys may
// recover Symbol, Proxy, or a reflective primitive through aliases without naming those capabilities.
export function isNumericLoopIndex(expr: ts.Expression): boolean {
  if (ts.isNumericLiteral(expr)) return true;
  if (!ts.isIdentifier(expr)) return false;
  const loop = ts.findAncestor(expr, ts.isForStatement);
  const scope = ts.findAncestor(expr, isReceiverBindingFunction);
  if (!loop || !scope || loop.pos < scope.pos || !loop.initializer || !ts.isVariableDeclarationList(loop.initializer))
    return false;
  const decl = loop.initializer.declarations[0];
  const inc = loop.incrementor;
  return (
    !!decl &&
    ts.isIdentifier(decl.name) &&
    decl.name.text === expr.text &&
    !!decl.initializer &&
    ts.isNumericLiteral(decl.initializer) &&
    !!inc &&
    (ts.isPostfixUnaryExpression(inc) || ts.isPrefixUnaryExpression(inc)) &&
    inc.operator === ts.SyntaxKind.PlusPlusToken &&
    ts.isIdentifier(inc.operand) &&
    inc.operand.text === expr.text &&
    !hasOtherBindingOrWrite(scope, decl.name, inc)
  );
}
