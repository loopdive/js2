// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What `dict(…)`, `defaultdict(factory, …)` and `update(…)` take: a dictionary or pairs of keys and values. */
import type { PythonBody, PythonValue } from "./body.js";
import { valuesFrom } from "./collection-values.js";
import { eachOf, isGenerator } from "./comprehensions.js";
import { refuse } from "./diagnostics.js";
import { type DictName, type DictType, type DictValue, isDict, isDictValue, runDict } from "./dictionaries.js";
import { elementOf } from "./iterators.js";
import { emptyCallOf } from "./literals.js";
import { lengthened } from "./open-types.js";
import type { Expression, Node } from "./syntax.js";
import { isTuple } from "./tuples.js";

/** The value of `expression`, a dictionary or pairs of keys and values, for a dictionary of the type `wanted`. */
export function entriesFrom(body: PythonBody, expression: Expression, wanted: DictType | undefined): PythonValue {
  const { module } = body;
  const made = emptyCallOf(body, expression) ?? expression.kind;
  if (wanted && (made === "dict" || made === "Counter"))
    return body.value(expression, module.dictOf(wanted.keyType, wanted.value, expression, made));
  return valuesFrom(body, expression, wanted && module.tupleOf([wanted.keyType, wanted.value]), true);
}

/** The type for a new dictionary of the class `name` with `entries`. */
export function typeOfEntries({ module }: PythonBody, name: DictName, { type }: PythonValue, at: Node): DictType {
  if (isDict(type)) return lengthened(module, module.dictOf(type.keyType, type.value, at, name), at);
  const pair = elementOf(type);
  if (!pair || !isTuple(pair) || pair.elements.length !== 2) return refuse(`${name}() of ${type} is not supported`, at);
  const [key, value] = pair.elements;
  return lengthened(module, module.dictOf(key!, value!, at, name), at);
}

export function filled(body: PythonBody, dict: DictValue, entries: PythonValue, at: Node): DictValue {
  runDict(body, isDictValue(entries) ? "_put_all" : "_put_pairs", [dict, entries], at);
  return dict;
}

/** `dict.update(expression)` */
export function updateDict(body: PythonBody, dict: DictValue, expression: Expression): void {
  if (!isGenerator(expression)) filled(body, dict, entriesFrom(body, expression, dict.type), expression);
  else
    eachOf(body, expression, body.module.tupleOf(dict.type.inside), (pair) =>
      runDict(body, "_put_pair", [dict, pair], expression),
    );
}
