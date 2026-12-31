// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a program makes a `deque`, and its methods. */
import { boundArguments, refuseKeywords } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { collectionCalls, elementFor, placeIn } from "./collection-type.js";
import { addValues, typeForValues, valuesFrom } from "./collection-values.js";
import { isGenerator } from "./comprehensions.js";
import { textConstant } from "./constants.js";
import { type DequeType, type DequeValue, isDeque, newDeque, runDeque } from "./deques.js";
import { refuse } from "./diagnostics.js";
import { emptyDequeType } from "./empty-literals.js";
import { callInstance, type GenericFunction } from "./generic.js";
import { DEQUES_MODULE, internalCalls } from "./library.js";
import { typeBy } from "./literals.js";
import type { ArithmeticOperator, Expression, ExpressionOf } from "./syntax.js";
import { isShown, reprOf } from "./texts.js";
import type { ValueType } from "./types.js";

/** Whether it makes no difference if the value is asked for earlier or later. */
const isPlain = ({ kind }: Expression): boolean => kind === "name" || kind === "int" || kind === "none";

/** What the call gives a parameter; no value yet for a generator, whose code runs once the deque is there. */
interface Argument {
  readonly expression: Expression;
  readonly value: PythonValue | undefined;
}

/** `deque(values, maxlen)`, a call of the class */
export function dequeCall(
  body: PythonBody,
  { definition: { parameters } }: GenericFunction,
  at: ExpressionOf<"call">,
  expected: ValueType | undefined,
): PythonValue {
  const { module } = body;
  const wanted = expected && isDeque(expected) ? expected : undefined;
  const [values, most] = boundArguments("deque", parameters, at, (value, index) => {
    if (value === parameters[index]!.standard) return undefined;
    if (index) return { expression: value, value: body.valueAs(value, module.optionalOf("int"), "maxlen") };
    return { expression: value, value: isGenerator(value) ? undefined : valuesFrom(body, value, wanted?.element) };
  });
  const typeOf = ({ expression, value }: Argument): DequeType => {
    const { type } = value ?? { type: typeBy(body, () => valuesFrom(body, expression, undefined)) };
    return typeForValues(body, type, (element) => module.dequeOf(element), "deque", at);
  };
  const deque = newDeque(body, wanted ?? (values ? typeOf(values) : emptyDequeType(body, at)));
  if (most) runDeque(body, "_limit", [deque, most.value!], at);
  if (values?.value) runDeque(body, "extend", [deque, values.value], at);
  else if (values) {
    // Python asks for what a generator goes through before it asks for `maxlen`.
    const { iterable } = (values.expression as ExpressionOf<"comprehension">).clauses[0]!;
    if (most && ![iterable, most.expression].some(isPlain))
      refuse("a maxlen beside a generator has to be a number or a variable", most.expression);
    extend(body, deque, values.expression);
  }
  return deque;
}

const extend = (body: PythonBody, deque: DequeValue, values: Expression): void =>
  addValues(body, runDeque, deque, values, ["append", "extend"]);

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
  const [values, more] = at.args;
  if (name.startsWith("extend") && values && !more) {
    addValues(body, runDeque, deque, values, [name === "extend" ? "append" : "appendleft", name]);
    return undefined;
  }
  const [, ...parameters] = generic.definition.parameters;
  const args = boundArguments(name, parameters, at, (arg, index) => {
    if (arg.kind === "none" && arg === parameters[index]!.standard) return { kind: "none" } as const;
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
  if (operator === "+") extend(body, deque, value);
  else if (operator === "*") runDeque(body, "_repeat", [deque, placeIn(body, body.value(value), value)], value);
  else refuse(`'${operator}=' on a deque is not supported`, value);
}

/** What only the code of `deque-code.ts` can call. */
export const internalDequeCall = internalCalls(DEQUES_MODULE, {
  ...collectionCalls(newDeque),
  // The message has the address of an instance without `__repr__`, which nothing can rely on.
  _named: (body, [value], at) => {
    const { type } = value!;
    return isShown(type) ? { type: "str", id: reprOf(body, value!, at) } : textConstant(body, `<${type} object>`);
  },
});
