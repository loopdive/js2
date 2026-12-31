// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9513) Puts calls into a source that show the operands of its typed operations while it runs:
 * `observe(operation, isFirst, place, aspect, value)` answers `value`, or a sixth argument where there is one.
 */
import { isPartOfOther, type TypedOperation } from "../../src/compiler/typed-operations.ts";
import { isStoreTarget } from "../../src/shared/binding-writes.ts";
import { ts } from "../../src/ts-api.ts";
import type { Wrap } from "../lib/wrapped-source.mts";

/** What has to stay the same for a guess to hold: the fields of an object, the function that is called, or the type. */
export type Aspect = "fields" | "function" | "type";

export interface ObservedOperation {
  readonly wraps: readonly Wrap[];
  /** Whether the wraps show all that a guess would depend on. */
  readonly isComplete: boolean;
}

const ITERATED: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.SpreadElement,
  ts.SyntaxKind.SpreadAssignment,
]);

function aspectOf(node: ts.Node, operand: ts.Expression): Aspect {
  const { parent } = operand;
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent))
    return parent.expression === operand ? "fields" : "type";
  if (ITERATED.has(parent.kind)) return "fields";
  if (ts.isBinaryExpression(node)) {
    const isRight = node.right === operand;
    if (node.operatorToken.kind === ts.SyntaxKind.InKeyword && isRight) return "fields";
    if (node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) return isRight ? "function" : "fields";
  }
  return ts.isCallExpression(node) || ts.isNewExpression(node) ? "function" : "type";
}

/** Whether a call around `operand` leaves the program as it is. In `a?.b.c`, `a?.b` can end the whole chain. */
function canWrap(operand: ts.Expression): boolean {
  const { parent, kind } = operand;
  const isInChain = ts.isOptionalChain(parent) && !parent.questionDotToken && ts.isOptionalChain(operand);
  const isEval = ts.isIdentifier(operand) && operand.text === "eval";
  return !isInChain && !isEval && kind !== ts.SyntaxKind.SuperKeyword;
}

const isPlain = (node: ts.Expression): boolean =>
  ts.isIdentifier(node) || ts.isLiteralExpression(node) || node.kind === ts.SyntaxKind.ThisKeyword;

/** Whether reading `target` once more than the program does changes nothing. */
function isReadable(target: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(target)) return isPlain(target.expression);
  if (ts.isElementAccessExpression(target)) return isPlain(target.expression) && isPlain(target.argumentExpression);
  return isPlain(target);
}

/** The expression that ends where `node` does or where its optional chain does, which `node` can end early. */
function wholeChain(node: ts.Node): ts.Node {
  let whole = node;
  while (ts.isOptionalChain(whole.parent) && whole.parent.expression === whole && !whole.parent.questionDotToken)
    whole = whole.parent;
  return whole;
}

export function observedOperation(
  { node, operands }: TypedOperation,
  index: number,
  observe: string,
): ObservedOperation {
  const wraps: Wrap[] = [];
  let isComplete = true;
  // No parenthesis in front, where it would continue the line before.
  const call = (place: number, aspect: Aspect): string =>
    `${observe}(${index},${wraps.length === 0},${place},"${aspect}",`;
  operands.forEach((operand, place) => {
    if (ts.isPrivateIdentifier(operand)) return;
    if (isStoreTarget(operand)) {
      if (!isReadable(operand)) isComplete = false;
      else if (ts.isBinaryExpression(node))
        wraps.push({ node: node.right, before: `(${call(place, "type")}${operand.getText()}),`, after: ")" });
      else wraps.push({ node, before: `${call(place, "type")}${operand.getText()},(`, after: "))" });
    } else if (canWrap(operand)) {
      // Only the callee of `new` needs a parenthesis.
      const [open, close] = ts.isNewExpression(node) && operand === node.expression ? ["(", ")"] : ["", ""];
      wraps.push({ node: operand, before: `${open}${call(place, aspectOf(node, operand))}(`, after: `))${close}` });
    } else isComplete = false;
  });
  const whole = wholeChain(node);
  // Shows at least how often the operation runs.
  if (wraps.length === 0 && !(ts.isExpression(whole) && isPartOfOther(whole)))
    wraps.push({ node: whole, before: `${call(0, "type")}(`, after: "))" });
  return { wraps, isComplete };
}
