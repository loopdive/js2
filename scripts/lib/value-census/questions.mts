// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Which questions an operation that needs a type asks of the analysis: a call asks for its targets, a member
// access for the place of its property, an `instanceof` for the prototypes, and every other operand for its type.
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { onlyBuiltIn } from "../../../src/ir/analysis/object-flow/only-built-in.ts";
import { type Access, isAccess } from "../../../src/ir/classes/sealed-places.ts";
import { isAssignmentOperator, isStoreTarget, skipOuterExpressions } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";

/**
 * What an operation does with an operand that is an object. `converted`: by methods that the object has to be asked
 * for. `iterated`: by its iterator, which only an array and a text have without one.
 */
export type Use = "taken" | "converted" | "iterated";

export type Question =
  | { readonly ask: "access"; readonly access: Access }
  | { readonly ask: "call"; readonly call: ts.CallExpression | ts.NewExpression; readonly callee: ts.Expression }
  | { readonly ask: "instance"; readonly test: ts.BinaryExpression }
  | { readonly ask: "value"; readonly operand: ts.Expression; readonly use: Use };

const { SyntaxKind } = ts;
/** The operators that take an object as it is: they compare it, or ask whether it is one. */
const TAKES_OBJECTS: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.InKeyword,
]);

function useOf(node: ts.Node): Use {
  if (ts.isBinaryExpression(node)) return TAKES_OBJECTS.has(node.operatorToken.kind) ? "taken" : "converted";
  if (ts.isPrefixUnaryExpression(node)) return node.operator === SyntaxKind.ExclamationToken ? "taken" : "converted";
  if (ts.isPostfixUnaryExpression(node) || ts.isTemplateExpression(node)) return "converted";
  return ts.isForOfStatement(node) || ts.isArrayLiteralExpression(node) ? "iterated" : "taken";
}

/** The member access that the operation reads or stores through, where it is not one itself. */
function targetOf(node: ts.Node): ts.Expression | undefined {
  if (ts.isBinaryExpression(node)) return isAssignmentOperator(node.operatorToken.kind) ? node.left : undefined;
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
    return isStoreTarget(skipOuterExpressions(node.operand)) ? node.operand : undefined;
  return ts.isDeleteExpression(node) ? node.expression : undefined;
}

function accessIn(node: ts.Node): Access | undefined {
  const target = isAccess(node) ? node : targetOf(node);
  const inner = target && skipOuterExpressions(target);
  return inner && isAccess(inner) ? inner : undefined;
}

/** The members of the language that run their receiver: `m.call(self)` and `m.apply(self, list)` are calls of `m`. */
const RUNS_RECEIVER: ReadonlySet<string | undefined> = new Set(["Function.prototype.call", "Function.prototype.apply"]);

/** The expression whose value the call runs. */
export function calleeOf(call: ts.CallExpression | ts.NewExpression, known: KnownTypes): ts.Expression {
  const callee = skipOuterExpressions(call.expression);
  const runsReceiver =
    ts.isCallExpression(call) && isAccess(callee) && RUNS_RECEIVER.has(onlyBuiltIn(known.expression(callee)));
  return runsReceiver ? skipOuterExpressions(callee.expression) : callee;
}

/** `operands`: those of the operation, as `typedOperations` gives them. */
export function questionsOf(known: KnownTypes, node: ts.Node, operands: readonly ts.Expression[]): readonly Question[] {
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    const spreads = operands.filter((operand) => ts.isSpreadElement(operand.parent));
    return [
      { ask: "call", call: node, callee: calleeOf(node, known) },
      ...spreads.map((operand): Question => ({ ask: "value", operand, use: "iterated" })),
    ];
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.InstanceOfKeyword)
    return [{ ask: "instance", test: node }];
  const access = accessIn(node);
  const use = useOf(node);
  const values = operands.filter((operand) => operand !== access?.expression);
  return [
    ...(access ? [{ ask: "access", access } as const] : []),
    ...values.map((operand): Question => ({ ask: "value", operand, use })),
  ];
}
