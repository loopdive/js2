// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Which questions an operation that needs a type asks of the analysis: a call asks for its targets, a member
// access for the place of its property, an `instanceof` for the prototypes, and every other operand for its type.
//
// Two things are not asked, and so not counted. A pattern takes its value apart by accesses that no node spells: the
// census asks for the value and for nothing of its parts. And `a == b` converts an object where the other side is a
// primitive value: here both sides are taken as they are.
import { EQUALITIES, LOGICAL } from "../../../src/compiler/typed-operations.ts";
import { runsReceiver } from "../../../src/ir/analysis/object-flow/functions.ts";
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { onlyBuiltIn } from "../../../src/ir/analysis/object-flow/only-built-in.ts";
import { type Access, isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { isAssignmentOperator, isStoreTarget, skipOuterExpressions } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";

/**
 * What an operation does with an operand that is an object. `converted`: by methods that the object has to be asked
 * for. `iterated`: by its iterator, which only an array and a text have without one. `listed`: it goes through the
 * properties that the object has, or looks for one by a name that no access spells.
 */
export type Use = "taken" | "converted" | "iterated" | "listed";

export type Question =
  | { readonly ask: "access"; readonly access: Access }
  | { readonly ask: "call"; readonly call: ts.CallExpression | ts.NewExpression; readonly callee: ts.Expression }
  | { readonly ask: "instance"; readonly test: ts.BinaryExpression }
  | { readonly ask: "value"; readonly operand: ts.Expression; readonly use: Use };

type Answering<Answer> = {
  readonly [Ask in Question["ask"]]: (question: Extract<Question, { readonly ask: Ask }>) => Answer;
};

/** One function for all questions, from one for each kind. */
export const answering =
  <Answer,>(each: Answering<Answer>) =>
  (question: Question): Answer =>
    (each[question.ask] as (question: Question) => Answer)(question);

/** The expressions whose values a question is about: it has an answer only where the analysis knows them all. */
export const askedOf = answering<readonly ts.Expression[]>({
  access: ({ access }) => [access.expression],
  call: ({ callee }) => [callee],
  instance: ({ test }) => [test.left, test.right],
  value: ({ operand }) => [operand],
});

const { SyntaxKind } = ts;
/** The operators that take an object as it is: they compare it, or ask whether it is one. */
const TAKES_OBJECTS: ReadonlySet<ts.SyntaxKind> = new Set([...EQUALITIES, ...LOGICAL]);

/** `key in object` turns the key into a name and looks for it in the object. */
function useInBinary({ operatorToken, right }: ts.BinaryExpression, operand: ts.Expression): Use {
  if (operatorToken.kind === SyntaxKind.InKeyword) return operand === right ? "listed" : "converted";
  return TAKES_OBJECTS.has(operatorToken.kind) ? "taken" : "converted";
}

/** What a declaration with a pattern does with the value that `operand` gives it. */
function useInPattern({ declarations }: ts.VariableDeclarationList, operand: ts.Expression): Use {
  const pattern = declarations.find(({ initializer }) => initializer === operand)!.name;
  return ts.isArrayBindingPattern(pattern) ? "iterated" : "listed";
}

function useOf(node: ts.Node, operand: ts.Expression): Use {
  if (ts.isBinaryExpression(node)) return useInBinary(node, operand);
  if (ts.isPrefixUnaryExpression(node)) return node.operator === SyntaxKind.ExclamationToken ? "taken" : "converted";
  if (ts.isPostfixUnaryExpression(node) || ts.isTemplateExpression(node)) return "converted";
  if (ts.isForOfStatement(node) || ts.isArrayLiteralExpression(node)) return "iterated";
  if (ts.isForInStatement(node) || ts.isObjectLiteralExpression(node)) return "listed";
  return ts.isVariableDeclarationList(node) ? useInPattern(node, operand) : "taken";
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

/**
 * The expression whose value the call runs: `m.call(self)` and `m.apply(self, list)` are calls of `m`. Which lists a
 * direct call can pass on is a decision of today's facts (`formOf` in `sealed-invocations.ts`), and no part of this.
 */
export function calleeOf(call: ts.CallExpression | ts.NewExpression, known: KnownTypes): ts.Expression {
  const callee = skipOuterExpressions(call.expression);
  const isPassedOn =
    ts.isCallExpression(call) && isAccess(callee) && runsReceiver(onlyBuiltIn(known.expression(callee)));
  return isPassedOn ? skipOuterExpressions(callee.expression) : callee;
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
  // The key of the access becomes a name.
  const key = access && ts.isElementAccessExpression(access) ? access.argumentExpression : undefined;
  const values = operands.filter((operand) => operand !== access?.expression);
  return [
    ...(access ? [{ ask: "access", access } as const] : []),
    ...values.map(
      (operand): Question => ({ ask: "value", operand, use: operand === key ? "converted" : useOf(node, operand) }),
    ),
  ];
}
