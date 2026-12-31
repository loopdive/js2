// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Tuples in our own Python code whose length depends on an argument that the compiler knows. */
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { comprehension } from "./comprehensions.js";
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import { tupleFrom } from "./long-tuples.js";
import { rangeArguments } from "./loops.js";
import { constantInteger } from "./numbers.js";
import type { ComprehensionClause, Expression, ExpressionOf } from "./syntax.js";
import { isTuple, newTuple } from "./tuples.js";

/**
 * `_tuple(… for index in range(…))`: one element for each `index`, which is a constant in the code of the element. If only
 * the run knows how many there are, or there is none, it is a tuple of any length.
 */
export function constantTuple(body: PythonBody, at: ExpressionOf<"call">): PythonValue {
  const generator = at.args[0] as ExpressionOf<"comprehension">;
  const { element, clauses } = generator;
  const values = elements(body, clauses, () => body.value(element));
  return values?.length ? newTuple(body, values) : tupleFrom(comprehension(body, generator) as ListValue);
}

function elements(
  body: PythonBody,
  [clause, ...inner]: readonly ComprehensionClause[],
  lower: () => PythonValue,
): readonly PythonValue[] | undefined {
  if (!clause) return [lower()];
  const { name } = clause.target as ExpressionOf<"name">;
  const range = rangeArguments(body, clause.iterable as ExpressionOf<"call">);
  const [start, stop] = range.map(constantInteger);
  if (start === undefined || stop === undefined) return undefined;
  const values: PythonValue[] = [];
  for (let value = start; value < stop; value++) {
    body.constants.set(name, { kind: "number", value });
    const found = elements(body, inner, lower);
    body.constants.delete(name);
    if (!found) return undefined;
    values.push(...found);
  }
  return values;
}

/** `call` with the elements of the tuple `values` for `*values`; one of any length stays, for a function that takes such. */
export function withoutStars(body: PythonBody, call: ExpressionOf<"call">): ExpressionOf<"call"> {
  if (!call.args.some(({ kind }) => kind === "starred")) return call;
  const lengths: number[] = [];
  const args = call.args.flatMap((arg) => {
    if (arg.kind !== "starred") return [arg];
    const { value: object, position } = arg;
    const type = object.kind === "name" ? body.typeOf(object.name) : undefined;
    if (!type || !isTuple(type)) {
      if (call.args.length === 1) return [arg];
      return refuse("'*' in a call is only supported in front of a variable with a tuple", arg);
    }
    lengths.push(type.elements.length);
    return type.elements.map(
      (_, value): Expression => ({ kind: "index", object, index: { kind: "int", value, position }, position }),
    );
  });
  const versions = derived(call, () => new Map<string, ExpressionOf<"call">>());
  const version = versions.get(lengths.join()) ?? { ...call, args };
  versions.set(lengths.join(), version);
  return version;
}
