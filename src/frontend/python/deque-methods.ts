// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a program makes a `deque`, and its methods. */
import { boundArguments, refuseKeywords } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { elementFor, placeIn } from "./collection-type.js";
import { type DequeType, type DequeValue, isDeque, newDeque, runDeque } from "./deques.js";
import { refuse } from "./diagnostics.js";
import { emptyDequeType } from "./empty-literals.js";
import { callInstance, type GenericFunction } from "./generic.js";
import { elementOf } from "./iterators.js";
import { DEQUES_MODULE } from "./library.js";
import { lengthened } from "./open-types.js";
import { valuesFrom } from "./set-methods.js";
import type { ArithmeticOperator, Expression, ExpressionOf } from "./syntax.js";
import type { ValueType } from "./types.js";

/** `deque(values, maxlen)`, a call of the class */
export function dequeCall(
  body: PythonBody,
  { definition: { parameters } }: GenericFunction,
  at: ExpressionOf<"call">,
  expected: ValueType | undefined,
): PythonValue {
  const [iterable] = parameters;
  const wanted = expected && isDeque(expected) ? expected : undefined;
  const limited = body.module.optionalOf("int");
  const [values, most] = boundArguments("deque", parameters, at, (value, index) => {
    if (index) return body.valueAs(value, limited, "maxlen");
    return value === iterable!.standard ? undefined : valuesFrom(body, value, wanted?.element);
  });
  const typeOfValues = (type: ValueType): DequeType => {
    const element = elementOf(type) ?? refuse(`a deque of ${type} is not supported`, at);
    return lengthened(body.module, body.module.dequeOf(element), at);
  };
  const deque = newDeque(body, wanted ?? (values ? typeOfValues(values.type) : emptyDequeType(body, at)));
  if (at.keywords.length || at.args.length > 1) runDeque(body, "_limit", [deque, most!], at);
  if (values) runDeque(body, "extend", [deque, values], at);
  return deque;
}

const TAKING_ELEMENT: ReadonlyMap<string, number> = new Map([
  ["append", 0],
  ["appendleft", 0],
  ["count", 0],
  ["index", 0],
  ["insert", 1],
  ["remove", 0],
]);

/** The call `at` of the method `name` of `deque`; undefined if it returns None. */
export function callDequeMethod(
  body: PythonBody,
  deque: DequeValue,
  name: string,
  at: ExpressionOf<"call">,
): PythonValue | undefined {
  refuseKeywords(at);
  const { type } = deque;
  const generic = body.module.library(DEQUES_MODULE)!.offered(name);
  if (!generic) return refuse(`the method '${name}' of ${type} is not supported`, at);
  const [, ...parameters] = generic.definition.parameters;
  const args = boundArguments(name, parameters, at, (arg, index) => {
    if (arg.kind === "none" && arg === parameters[index]!.standard) return { kind: "none" } as const;
    if (name.startsWith("extend")) return valuesFrom(body, arg, type.element);
    if (TAKING_ELEMENT.get(name) === index) return elementFor(body, deque, body.value(arg, type.element), arg);
    return placeIn(body, body.value(arg), arg);
  });
  return callInstance(body, generic, [deque, ...args], at);
}

/** `deque operator= value`, which changes the deque. */
export function changeDeque(
  body: PythonBody,
  operator: ArithmeticOperator,
  deque: DequeValue,
  value: Expression,
): void {
  if (operator === "+") runDeque(body, "extend", [deque, valuesFrom(body, value, deque.type.element)], value);
  else if (operator === "*") runDeque(body, "_repeat", [deque, placeIn(body, body.value(value), value)], value);
  else refuse(`'${operator}=' on a deque is not supported`, value);
}
