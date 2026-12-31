// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which value of a call belongs to which parameter. */
import { refuse } from "./diagnostics.js";
import type { Expression, ExpressionOf, Parameter } from "./syntax.js";

export function builtinArguments(name: string, at: ExpressionOf<"call">): readonly Expression[] {
  if ((name === "int" || name === "float") && at.keywords.length) {
    if (at.keywords.some(({ name }) => name === undefined)) refuse("'**' in a call is not supported", at);
    return [...at.args, ...at.keywords.map(({ value }) => value)];
  }
  if (name !== "print") refuseKeywords(at);
  return at.args;
}

export function refuseKeywords({ keywords: [keyword] }: ExpressionOf<"call">): void {
  if (keyword)
    refuse("arguments by name are only supported for print and for functions with their own code", keyword.value);
}

/** The arguments of `at` by name, none of which can be `*values` or `**names`. */
export function refuseStars({ args, keywords }: ExpressionOf<"call">): readonly { name: string; value: Expression }[] {
  const star = args.find(({ kind }) => kind === "starred");
  if (star) refuse("'*' in a call of a partial function is not supported", star);
  return keywords.map(({ name, value }) => ({
    name: name ?? refuse("'**' in a call is not supported", value),
    value,
  }));
}

/**
 * What `lower` makes of the value of each parameter, in the order of the parameters. As in Python, the values of the call
 * come first, in the order of its text.
 */
export function boundArguments<V>(
  name: string,
  parameters: readonly Parameter[],
  at: ExpressionOf<"call">,
  lower: (value: Expression, index: number) => V,
): readonly V[] {
  const given = new Map<number, V>();
  const positional = parameters.flatMap(({ only }, index) => (only === "keyword" ? [] : [index]));
  if (at.args.length > positional.length)
    refuse(`${name}() takes ${positional.length} arguments, not ${at.args.length}`, at);
  at.args.forEach((arg, index) => given.set(positional[index]!, lower(arg, positional[index]!)));
  for (const { name: keyword, value } of at.keywords) {
    if (keyword === undefined) refuse("'**' in a call is not supported", value);
    const index = parameters.findIndex(({ name: parameter, only }) => parameter === keyword && only !== "position");
    if (index < 0) refuse(`${name}() has no parameter '${keyword}'`, value);
    if (given.has(index)) refuse(`${name}() gets two values for '${keyword}'`, value);
    given.set(index, lower(value, index));
  }
  return parameters.map(({ name: parameter, standard }, index) =>
    given.has(index)
      ? given.get(index)!
      : lower(standard ?? refuse(`${name}() needs a value for '${parameter}'`, at), index),
  );
}
