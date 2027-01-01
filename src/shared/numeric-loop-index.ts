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

/** The counter of a `for` loop: it changes by one from turn to turn, and nothing else binds or writes its name. */
export interface LoopCounter {
  readonly loop: ts.ForStatement;
  readonly start: ts.Expression;
  readonly step: 1 | -1;
}

/** The counter that the variable `read` is, of the `for` loop next around it. */
export function loopCounterOf(read: ts.Identifier): LoopCounter | undefined {
  const loop = ts.findAncestor(read, ts.isForStatement);
  const scope = ts.findAncestor(read, isReceiverBindingFunction);
  if (!loop || !scope || loop.pos < scope.pos || !loop.initializer || !ts.isVariableDeclarationList(loop.initializer))
    return undefined;
  const decl = loop.initializer.declarations[0];
  const inc = loop.incrementor;
  if (!decl?.initializer || !ts.isIdentifier(decl.name) || decl.name.text !== read.text) return undefined;
  if (!inc || !(ts.isPostfixUnaryExpression(inc) || ts.isPrefixUnaryExpression(inc))) return undefined;
  const step =
    inc.operator === ts.SyntaxKind.PlusPlusToken ? 1 : inc.operator === ts.SyntaxKind.MinusMinusToken ? -1 : undefined;
  if (!step || !ts.isIdentifier(inc.operand) || inc.operand.text !== read.text) return undefined;
  return hasOtherBindingOrWrite(scope, decl.name, inc) ? undefined : { loop, start: decl.initializer, step };
}

// A local numeric for-counter cannot spell an intrinsic property name. Unproven computed keys may
// recover Symbol, Proxy, or a reflective primitive through aliases without naming those capabilities.
export function isNumericLoopIndex(expr: ts.Expression): boolean {
  if (ts.isNumericLiteral(expr)) return true;
  const counter = ts.isIdentifier(expr) ? loopCounterOf(expr) : undefined;
  return counter?.step === 1 && ts.isNumericLiteral(counter.start);
}
