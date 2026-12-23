// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8532) Whether a call's source tells how many arguments it passes. A direct call of a source function needs the
 * count; a call without it collects its arguments at run time and goes through the callee's value. A built-in's call
 * goes through the value with any spread argument.
 */
import { sourceWritesPrototype } from "../../shared/intrinsic-prototype-writes.js";
import { ts } from "../../ts-api.js";

/**
 * The argument expressions, the elements of a dense array literal in the place of its spread (`f(a, ...[b, c])` passes
 * three); `undefined` where another spread leaves the count to run time, or the source writes a member of
 * `Array.prototype`, which may be the iterator the spread takes the elements from (#8604).
 */
export function countedArguments(args: readonly ts.Expression[]): readonly ts.Expression[] | undefined {
  const expressions = args.flatMap((argument) =>
    ts.isSpreadElement(argument) &&
    ts.isArrayLiteralExpression(argument.expression) &&
    !sourceWritesPrototype(argument.getSourceFile(), "Array")
      ? [...argument.expression.elements]
      : [argument],
  );
  return expressions.some((expression) => ts.isSpreadElement(expression) || ts.isOmittedExpression(expression))
    ? undefined
    : expressions;
}

export const hasSpreadArgument = (call: ts.CallExpression): boolean => call.arguments.some(ts.isSpreadElement);

/** Whether the source tells how many arguments `call` passes, so that it can be the callee's direct call. */
export const hasCountedArguments = (call: ts.CallExpression): boolean => countedArguments(call.arguments) !== undefined;
