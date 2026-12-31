// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8532) Whether a call's source tells how many arguments it passes. A direct call of a source function needs the
 * count; a call without it collects its arguments at run time and goes through the callee's value. A built-in's call
 * goes through the value with any spread argument.
 */
import { sourceMayReplaceArrayIterator } from "../../shared/intrinsic-prototype-writes.js";
import { ts } from "../../ts-api.js";
import { mayReadByKey } from "../realm/builtin-global-binding.js";

const replacesIterator = new WeakMap<ts.SourceFile, boolean>();

/** `sourceMayReplaceArrayIterator`, answered once for a file. */
export function mayReplaceArrayIterator(file: ts.SourceFile): boolean {
  let replaces = replacesIterator.get(file);
  if (replaces === undefined) {
    replaces = sourceMayReplaceArrayIterator(file, (names) => mayReadByKey(file, names));
    replacesIterator.set(file, replaces);
  }
  return replaces;
}

/**
 * The argument expressions, the elements of a dense array literal in the place of its spread (`f(a, ...[b, c])` passes
 * three); `undefined` where another spread leaves the count to run time, or the file may replace the iterator the
 * spread takes the elements from (a replacement in another file: #8604).
 */
export function countedArguments(args: readonly ts.Expression[]): readonly ts.Expression[] | undefined {
  const expressions = args.flatMap((argument) =>
    ts.isSpreadElement(argument) &&
    ts.isArrayLiteralExpression(argument.expression) &&
    !mayReplaceArrayIterator(argument.getSourceFile())
      ? [...argument.expression.elements]
      : [argument],
  );
  return expressions.some((expression) => ts.isSpreadElement(expression) || ts.isOmittedExpression(expression))
    ? undefined
    : expressions;
}

/** Whether a call or a `new` spreads an argument. */
export const hasSpreadArgument = (site: { readonly arguments?: readonly ts.Expression[] }): boolean =>
  site.arguments?.some(ts.isSpreadElement) === true;

/** Whether the source tells how many arguments `call` passes, so that it can be the callee's direct call. */
export const hasCountedArguments = (call: ts.CallExpression): boolean => countedArguments(call.arguments) !== undefined;
