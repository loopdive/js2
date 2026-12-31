// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Tuples in our own Python code whose length depends on an argument that the compiler knows. */
import type { PythonBody, PythonValue } from "./body.js";
import { refuse } from "./diagnostics.js";
import { rangeArguments } from "./loops.js";
import { rangeOf } from "./numbers.js";
import type { ComprehensionClause, Expression, ExpressionOf, Node } from "./syntax.js";
import { isTuple, newTuple } from "./tuples.js";

/** `_tuple(… for index in range(…))`: one element for each `index`, which is a constant in the code of the element. */
export function constantTuple(body: PythonBody, at: ExpressionOf<"call">): PythonValue {
  const { element, clauses } = at.args[0] as ExpressionOf<"comprehension">;
  const values = elements(body, clauses, () => body.value(element));
  return values.length ? newTuple(body, values) : refuse("an empty tuple is not supported", at);
}

function elements(
  body: PythonBody,
  [clause, ...inner]: readonly ComprehensionClause[],
  lower: () => PythonValue,
): readonly PythonValue[] {
  if (!clause) return [lower()];
  const { name } = clause.target as ExpressionOf<"name">;
  const range = rangeArguments(body, clause.iterable as ExpressionOf<"call">);
  const [start, stop] = range.map((value) => constantNumber(value, clause.iterable));
  const values: PythonValue[] = [];
  for (let value = start!; value < stop!; value++) {
    body.constants.set(name, { kind: "number", value });
    values.push(...elements(body, inner, lower));
  }
  body.constants.delete(name);
  return values;
}

function constantNumber(value: PythonValue, at: Node): number {
  const { min, max } = rangeOf(value);
  return min === max ? min : refuse("this number has to be a constant", at);
}

/** What stands for a call with `*values`: the same each time, since a refusal is remembered by its place in the tree. */
const spread = new WeakMap<Expression, ExpressionOf<"call">>();

/** `call` with the elements of the tuple `values` for `*values`. */
export function withoutStars(body: PythonBody, call: ExpressionOf<"call">): ExpressionOf<"call"> {
  if (!call.args.some(({ kind }) => kind === "starred")) return call;
  const args = call.args.flatMap((arg) => {
    if (arg.kind !== "starred") return [arg];
    const { value: object, position } = arg;
    const type = object.kind === "name" ? body.typeOf(object.name) : undefined;
    if (!type || !isTuple(type))
      return refuse("'*' in a call is only supported in front of a variable with a tuple", arg);
    return type.elements.map(
      (_, value): Expression => ({ kind: "index", object, index: { kind: "int", value, position }, position }),
    );
  });
  const known = spread.get(call);
  if (known?.args.length === args.length) return known;
  const made = { ...call, args };
  spread.set(call, made);
  return made;
}
