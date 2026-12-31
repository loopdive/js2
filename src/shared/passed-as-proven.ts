// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8968, #9065) What flows into the parameters and results `checker/declared-types.ts` declares. */
import type { TypeOracle } from "../checker/oracle.js";
import { ts } from "../ts-api.js";
import { knownClosureOf } from "./known-closures.js";
import {
  isLogicalAssignmentTarget,
  isPlainAssignmentTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "./binding-writes.js";

/** A type of `withDeclaredTypes`: it has no text. */
export const isProvenAnnotation = (type: ts.TypeNode | undefined): boolean =>
  type !== undefined && type.pos === type.end;

/**
 * `argument` is what a call passes for a parameter `withDeclaredTypes` declared: the call converts it to that type,
 * which the parameter cannot tell from the value itself.
 */
export function isPassedAsProven(value: ts.Expression, oracle: TypeOracle): boolean {
  const argument = outermostParenthesized(value);
  const call = argument.parent;
  if (ts.isCallExpression(call) && knownClosureOf(call)?.parameters[call.arguments.indexOf(argument)] === "number")
    return true;
  if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return false;
  const callee = oracle.aliasedValueDeclarationOf(call.expression);
  if (!callee || !ts.isFunctionDeclaration(callee)) return false;
  return isProvenAnnotation(callee.parameters[call.arguments.indexOf(argument)]?.type);
}

/** `value` is returned as a result `withDeclaredTypes` declared: the return converts it, as a call does its argument. */
export function isReturnedAsProven(value: ts.Expression): boolean {
  const returned = outermostParenthesized(value);
  const { parent } = returned;
  if (ts.isArrowFunction(parent) && parent.body === returned) return isProvenAnnotation(parent.type);
  return ts.isReturnStatement(parent) && isProvenAnnotation(ts.findAncestor(parent, ts.isFunctionLike)?.type);
}

/** `target` names a parameter `withDeclaredTypes` declared: a store converts its value, as a call does its argument. */
export function takesProven(target: ts.Expression, oracle: TypeOracle): boolean {
  const name = skipOuterExpressions(target);
  const declaration = ts.isIdentifier(name) ? oracle.valueDeclarationOf(name) : undefined;
  return declaration !== undefined && ts.isParameter(declaration) && isProvenAnnotation(declaration.type);
}

/** `value` is stored into such a parameter, by `=` or a logical assignment. */
export function isStoredAsProven(value: ts.Expression, oracle: TypeOracle): boolean {
  const stored = outermostParenthesized(value);
  const { parent } = stored;
  return (
    ts.isBinaryExpression(parent) &&
    parent.right === stored &&
    (isPlainAssignmentTarget(parent.left) || isLogicalAssignmentTarget(parent.left)) &&
    takesProven(parent.left, oracle)
  );
}
