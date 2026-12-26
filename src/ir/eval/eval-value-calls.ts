// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Calls that reach the realm's `eval` or `Function` other than by the global's name. */
import { assignedValue, isAssignmentOperator, isCommaExpression, stripParens } from "../../shared/binding-writes.js";
import { sourceWritesMemberNamed } from "../../shared/intrinsic-prototype-writes.js";
import { constantTexts, primitiveToStringValue } from "../../shared/literal-string-value.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { resolvesToSourceBinding } from "../analysis/ast-scope.js";
import { resolvesPastWiths } from "./with-objects.js";

const isEvalName = (expression: ts.Expression): boolean => {
  const node = stripParens(expression);
  return ts.isIdentifier(node) && node.text === "eval";
};

/**
 * The names that `var e = eval` or `e = eval` stores the global `eval` into, somewhere in `file`, and those of the
 * parameters a call may pass it to: of every function that has one in its place.
 */
export function namesHoldingEval(file: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const places = new Set<number>();
  const parameters: ts.NodeArray<ts.ParameterDeclaration>[] = [];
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
    if (ts.isCallExpression(node) || ts.isNewExpression(node))
      node.arguments?.forEach((argument, place) => isEvalName(argument) && places.add(place));
    if (ts.isFunctionLike(node)) parameters.push(node.parameters);
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (const list of parameters)
    list.forEach(({ name }, place) => places.has(place) && ts.isIdentifier(name) && names.add(name.text));
  return names;
}

/**
 * Whether the callee may be the global `eval` as a value: one of the names `holders`, or `(1, eval)`. In a `with` body, a
 * held one is taken only in `program` itself, whose code is all that may give a `with` object a member.
 */
export function mayCallHeldEval(
  call: ts.CallExpression,
  holders: ReadonlySet<string>,
  program: ts.SourceFile,
): boolean {
  if (call.questionDotToken) return false;
  const callee = stripParens(call.expression);
  if (!ts.isIdentifier(callee))
    return ts.isBinaryExpression(callee) && isCommaExpression(callee) && isEvalName(callee.right);
  if (!isInWithBody(call, true)) return holders.has(callee.text);
  // The object of a `with` may hold another `eval`, or a function of another name whose call would get that object
  // as `this`.
  const file = call.getSourceFile();
  if (isEvalName(callee)) return !resolvesToSourceBinding(callee) && !sourceWritesMemberNamed(file, "eval");
  return holders.has(callee.text) && file === program && resolvesPastWiths(call, callee.text);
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
