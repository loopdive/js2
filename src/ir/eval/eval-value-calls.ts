// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Calls that reach the realm's `eval` or `Function` other than by the global's name. */
import { assignedValue, isAssignmentOperator, isCommaExpression, stripParens } from "../../shared/binding-writes.js";
import { sourceWritesMemberNamed } from "../../shared/intrinsic-prototype-writes.js";
import { constantTexts, primitiveToStringValue } from "../../shared/literal-string-value.js";
import { ts } from "../../ts-api.js";
import { resolvesToSourceBinding } from "../analysis/ast-scope.js";

const isEvalName = (expression: ts.Expression): boolean => {
  const node = stripParens(expression);
  return ts.isIdentifier(node) && node.text === "eval";
};

/** The names that `var e = eval` or `e = eval` stores the global `eval` into, somewhere in `file`. */
export function namesHoldingEval(file: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isEvalName(node.initializer)
    )
      names.add(node.name.text);
    if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      const target = stripParens(node.left);
      if (ts.isIdentifier(target) && isEvalName(assignedValue(node))) names.add(target.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** Whether the callee may be the global `eval` as a value: one of the names `holders`, or `(1, eval)`. */
export function mayCallHeldEval(call: ts.CallExpression, holders: ReadonlySet<string>): boolean {
  if (call.questionDotToken) return false;
  const callee = stripParens(call.expression);
  const inWith = ts.findAncestor(call, ts.isWithStatement) !== undefined;
  // The object of a `with` may hold another `eval`, or give a function of another name a receiver.
  if (ts.isIdentifier(callee))
    return inWith ? isEvalName(callee) && !resolvesToSourceBinding(callee) : holders.has(callee.text);
  return ts.isBinaryExpression(callee) && isCommaExpression(callee) && isEvalName(callee.right);
}

/** Whether `expression` names the realm's `Function`. */
export function isBuiltInFunction(expression: ts.Expression, isBuiltin: (name: ts.Identifier) => boolean): boolean {
  const node = stripParens(expression);
  return ts.isIdentifier(node) && node.text === "Function" && isBuiltin(node);
}

/**
 * `Function.call(receiver, "…")` as `(receiver, Function("…"))`: the built-in ignores its receiver (§20.2.1.1). Only
 * with the realm's own `call`, and where evaluating the arguments runs no code.
 */
export function functionThroughCall(
  call: ts.CallExpression,
  isBuiltin: (name: ts.Identifier) => boolean,
  make: (texts: readonly string[]) => string,
): string | undefined {
  const method = call.questionDotToken ? undefined : stripParens(call.expression);
  if (!method || !ts.isPropertyAccessExpression(method) || method.questionDotToken || method.name.text !== "call")
    return undefined;
  if (!isBuiltInFunction(method.expression, isBuiltin)) return undefined;
  const [receiver, ...passed] = call.arguments;
  const texts = constantTexts(passed);
  if (!receiver || !texts) return undefined;
  const readsOnly = ts.isIdentifier(receiver) || receiver.kind === ts.SyntaxKind.ThisKeyword;
  if (!readsOnly && primitiveToStringValue(receiver) === undefined) return undefined;
  if (sourceWritesMemberNamed(call.getSourceFile(), "call")) return undefined;
  return `(${receiver.getText()}, ${make(texts)})`;
}
