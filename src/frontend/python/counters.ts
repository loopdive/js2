// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `Counter` of `collections`: how one is made, its operators and its own methods. What they do is in `counter-code.ts`. */
import { refuseKeywords } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { typeForValues, valuesFrom } from "./collection-values.js";
import { eachOf, isGenerator } from "./comprehensions.js";
import { refuse } from "./diagnostics.js";
import { askDict, type DictType, type DictValue, isDictValue, keyFor, newDict, runDict } from "./dictionaries.js";
import { emptyTypeOf } from "./empty-literals.js";
import { callGeneric } from "./generic.js";
import { DICTIONARIES_MODULE } from "./library.js";
import { intConstant } from "./numbers.js";
import { isInt } from "./types.js";
import type { ArithmeticOperator, Expression, ExpressionOf, Node } from "./syntax.js";

const isCounter = (value: PythonValue): value is DictValue => isDictValue(value) && value.type.name === "Counter";

/** `Counter(values)`, where `values` can be undefined */
export function newCounter(
  body: PythonBody,
  values: Expression | undefined,
  wanted: DictType | undefined,
  at: Node,
): DictValue {
  if (!values) return newDict(body, wanted ?? emptyTypeOf(body, "Counter", "int", at));
  const given = valuesFrom(body, values, wanted?.keyType, true);
  const type =
    wanted ?? typeForValues(body, given.type, (key) => body.module.dictOf(key, "int", at, "Counter"), "Counter", at);
  const counter = newDict(body, type);
  count(body, counter, given, 1, at);
  return counter;
}

/** Add `sign` for each of `values`, or `sign` times the counts of a dictionary. */
function count(body: PythonBody, counter: DictValue, values: PythonValue, sign: 1 | -1, at: Node): void {
  if (isDictValue(values) && !isInt(values.type.value))
    refuse(`counts of type ${values.type.value} are not supported`, at);
  runDict(body, isDictValue(values) ? "_count_all" : "_count_each", [counter, values, intConstant(body, sign)], at);
}

const OPERATORS: Readonly<Partial<Record<ArithmeticOperator, readonly [name: string, inPlace: string]>>> = {
  "+": ["_sum", "_add_counts"],
  "-": ["_difference", "_take_counts"],
  "|": ["_union", "_raise_counts"],
  "&": ["_intersection", "_lower_counts"],
};

/** `left operator right`; undefined for other values than two counters and for other operators. */
export function ofCounters(
  body: PythonBody,
  operator: ArithmeticOperator,
  left: PythonValue,
  right: PythonValue,
  at: Node,
): PythonValue | undefined {
  const [name] = (isCounter(left) && left.type === right.type && OPERATORS[operator]) || [];
  return name ? askDict(body, name, [left, right], at) : undefined;
}

/** `left operator= right`, which changes the counter `left`; false for what does not. */
export function changesCounter(
  body: PythonBody,
  operator: ArithmeticOperator,
  left: PythonValue,
  right: PythonValue,
  at: Node,
): boolean {
  const [, inPlace] = (isCounter(left) && left.type === right.type && OPERATORS[operator]) || [];
  if (inPlace) runDict(body, inPlace, [left, right], at);
  return inPlace !== undefined;
}

const SIGNS: Readonly<Record<string, 1 | -1>> = { update: 1, subtract: -1 };
const METHODS: ReadonlySet<string> = new Set([...Object.keys(SIGNS), "elements", "most_common", "total"]);

/** Whether `name` is a method that a dictionary does not have, or not so. */
export const isMethodOfCounter = (counter: DictValue, name: string): boolean => isCounter(counter) && METHODS.has(name);

/** The call `at` of such a method; undefined if it returns None. */
export function callCounterMethod(
  body: PythonBody,
  object: Expression,
  counter: DictValue,
  name: string,
  at: ExpressionOf<"call">,
): PythonValue | undefined {
  refuseKeywords(at);
  const sign = SIGNS[name];
  if (sign === undefined) {
    const generic = body.module.library(DICTIONARIES_MODULE)!.generic(name)!;
    const args = [object, ...at.args];
    return callGeneric(body, generic, { ...at, args }, (arg) => (arg === object ? counter : body.value(arg)));
  }
  const [values, more] = at.args;
  if (more) refuse(`${name}() takes at most 1 argument, not ${at.args.length}`, at);
  if (!values) return undefined;
  const { keyType } = counter.type;
  if (isGenerator(values))
    eachOf(body, values, keyType, (value) =>
      runDict(body, "_add", [counter, keyFor(body, counter, value, values), intConstant(body, sign)], values),
    );
  else count(body, counter, valuesFrom(body, values, keyType, true), sign, at);
  return undefined;
}
