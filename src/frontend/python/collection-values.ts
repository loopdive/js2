// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where the elements of a new or a changed set or deque come from. */
import { hasAny } from "./any.js";
import type { PythonBody, PythonValue } from "./body.js";
import { type CollectionType, type CollectionValue, elementFor } from "./collection-type.js";
import { comprehension, eachOf, isGenerator } from "./comprehensions.js";
import type { DictType } from "./dictionaries.js";
import { refuse } from "./diagnostics.js";
import { lowerOnce } from "./iteration.js";
import { elementOf } from "./iterators.js";
import { emptyCallOf, isEmpty } from "./literals.js";
import { iterableOf } from "./loops.js";
import { lengthened } from "./open-types.js";
import { isSetName } from "./sets.js";
import type { Expression, Node } from "./syntax.js";
import { isTupleValue } from "./tuples.js";
import { listOf, type ValueType } from "./types.js";

/** The value of `expression`, which gives elements of the type `element`, for the Python code of sets or deques. */
export function valuesFrom(body: PythonBody, expression: Expression, element: ValueType | undefined): PythonValue {
  if (isGenerator(expression)) return comprehension(body, { ...expression, result: "list" });
  const value =
    element && (expression.kind === "list" || isEmpty(body, expression))
      ? body.value(expression, typeOfValues(body, expression, element))
      : lowerOnce(body, expression);
  return hasAny(value) || isTupleValue(value) ? iterableOf(body, value, expression) : value;
}

function typeOfValues(body: PythonBody, expression: Expression, element: ValueType): ValueType {
  const { module } = body;
  const made = emptyCallOf(body, expression);
  if (made === "deque") return module.dequeOf(element);
  return made && isSetName(made) ? module.setOf(made, element, expression) : listOf(element);
}

/**
 * Put the values of `expression` into `collection` with the function `one` for each or `all` for all of them. As in
 * Python, the collection grows with each value of a generator, which the code for the next one can see.
 */
export function addValues(
  body: PythonBody,
  run: (body: PythonBody, name: string, args: readonly PythonValue[], at: Node) => unknown,
  collection: CollectionValue,
  expression: Expression,
  [one, all]: readonly [one: string, all: string],
): void {
  const { element } = collection.type;
  if (isGenerator(expression))
    eachOf(body, expression, element, (value) =>
      run(body, one, [collection, elementFor(body, collection, value, expression)], expression),
    );
  else run(body, all, [collection, valuesFrom(body, expression, element)], expression);
}

/** The type that `make` makes for a new collection with the elements that a value of the type `values` gives. */
export function typeForValues<T extends CollectionType | DictType>(
  { module }: PythonBody,
  values: ValueType,
  make: (element: ValueType) => T,
  name: string,
  at: Node,
): T {
  const element = elementOf(values) ?? refuse(`a ${name} of ${values} is not supported`, at);
  return lengthened(module, make(element) as T & ValueType, at);
}
