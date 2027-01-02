// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What takes tuples of a fixed length and `tuple[X, ...]` alike. */
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { refuse } from "./diagnostics.js";
import { isListValue } from "./lists.js";
import { listOfTuple } from "./literals.js";
import { elementsIn, isAnyTuple, isLongTupleValue, type LongTupleValue, tupleFrom } from "./long-tuples.js";
import { intConstant } from "./numbers.js";
import type { Node } from "./syntax.js";
import { elementsOf, isTupleValue, newTuple } from "./tuples.js";
import { adapted } from "./unions.js";

/** `value`, if it is a tuple, as one of any length; undefined for another value. */
export function asLongTuple(body: PythonBody, value: PythonValue, at: Node): LongTupleValue | undefined {
  if (isTupleValue(value)) return tupleFrom(listOfTuple(body, value, at));
  return isLongTupleValue(value) ? value : undefined;
}

/** Two tuples, at least one of which is `tuple[X, ...]`, in the type of that one; undefined for others. */
export function alikeTuples(
  body: PythonBody,
  left: PythonValue,
  right: PythonValue,
): readonly [LongTupleValue, LongTupleValue] | undefined {
  const long = [left, right].find(isLongTupleValue);
  if (!long) return undefined;
  const [one, other] = [adapted(body, left, long.type), adapted(body, right, long.type)];
  return isLongTupleValue(one) && isLongTupleValue(other) && one.type === other.type ? [one, other] : undefined;
}

/** `left + right` for two tuples; undefined for other values. */
export function joinedTuples(body: PythonBody, left: PythonValue, right: PythonValue): PythonValue | undefined {
  if (isTupleValue(left) && isTupleValue(right)) {
    const parts = [left, right].flatMap((tuple) =>
      tuple.type.elements.map((_, index) => elementsOf(body, tuple)(index)),
    );
    return newTuple(body, parts);
  }
  const alike = alikeTuples(body, left, right);
  if (!alike) return undefined;
  return { ...alike[0], id: body.callListPrelude("_joined", elementsIn(alike[0]), elementsIn(alike[1])).id };
}

/** What `*values` can be, for refusals. */
export const STARRED =
  "'*' is only supported in a call: in front of a variable with a tuple, or of a list of all arguments for a function that takes any number";

/** The tuple of all arguments of a call for `*all`. */
export function tupleOfAll(body: PythonBody, all: PythonValue, at: Node): PythonValue {
  // The program can change its own list later.
  if (isListValue(all)) return tupleFrom(body.callListPrelude("_repeated", all, intConstant(body, 1)) as ListValue);
  return isAnyTuple(all.type) ? all : refuse(STARRED, at);
}
