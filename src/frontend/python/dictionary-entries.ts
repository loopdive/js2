// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What `dict(…)`, `defaultdict(factory, …)` and `update(…)` take: a dictionary or pairs of keys and values. */
import type { PythonBody, PythonValue } from "./body.js";
import { valuesFrom } from "./collection-values.js";
import { refuse } from "./diagnostics.js";
import { type DictName, type DictType, type DictValue, isDict, isDictValue, runDict } from "./dictionaries.js";
import { elementOf } from "./iterators.js";
import { lengthened } from "./open-types.js";
import type { Expression, Node } from "./syntax.js";
import { isTuple } from "./tuples.js";

/** The value of `expression`, a dictionary or pairs of keys and values, for a dictionary of the type `wanted`. */
export function entriesFrom(body: PythonBody, expression: Expression, wanted: DictType | undefined): PythonValue {
  const { module } = body;
  if (expression.kind === "dict")
    return body.value(expression, wanted && module.dictOf(wanted.keyType, wanted.value, expression));
  return valuesFrom(body, expression, wanted && module.tupleOf([wanted.keyType, wanted.value]));
}

/** The type for a new dictionary of the class `name` with `entries`. */
export function typeOfEntries({ module }: PythonBody, name: string, { type }: PythonValue, at: Node): DictType {
  const pair = elementOf(type);
  const isPair = pair && isTuple(pair) && pair.elements.length === 2;
  const [key, value] = isDict(type)
    ? type.inside
    : isPair
      ? pair.elements
      : refuse(`${name}() of ${type} is not supported`, at);
  return lengthened(module, module.dictOf(key!, value!, at, name as DictName), at);
}

export function filled(body: PythonBody, dict: DictValue, entries: PythonValue, at: Node): DictValue {
  runDict(body, isDictValue(entries) ? "_put_all" : "_put_pairs", [dict, entries], at);
  return dict;
}
