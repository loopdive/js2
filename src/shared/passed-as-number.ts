// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8968) The arguments of the parameters `checker/declared-numbers.ts` declares as numbers. */
import type { TypeOracle } from "../checker/oracle.js";
import { ts } from "../ts-api.js";
import { outermostParenthesized } from "./binding-writes.js";

/**
 * `argument` is what a call passes for a parameter `withDeclaredNumbers` declared: the call applies ToNumber to
 * it, which the parameter cannot tell from the value itself.
 */
export function isPassedAsNumber(value: ts.Expression, oracle: TypeOracle): boolean {
  const argument = outermostParenthesized(value);
  const call = argument.parent;
  if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return false;
  const callee = oracle.aliasedValueDeclarationOf(call.expression);
  if (!callee || !ts.isFunctionDeclaration(callee)) return false;
  return isDeclaredNumber(callee.parameters[call.arguments.indexOf(argument)]?.type);
}

/** The type of a parameter or a result that `withDeclaredNumbers` declared: it has no text. */
export const isDeclaredNumber = (type: ts.TypeNode | undefined): boolean => type !== undefined && type.pos === type.end;
