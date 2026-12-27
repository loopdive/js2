// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a program writes sets: `{1, 2}`, `set(values)`, and the methods. */
import { hasAny } from "./any.js";
import { refuseKeywords } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { comprehension, eachOf, isGenerator } from "./comprehensions.js";
import { refuse } from "./diagnostics.js";
import { lowerOnce } from "./iteration.js";
import { elementOf } from "./iterators.js";
import { alike, isEmpty, isEmptySet, MAX_ELEMENTS } from "./literals.js";
import { typesInside } from "./empty-literals.js";
import { lengthened } from "./open-types.js";
import { newList } from "./lists.js";
import { iterableOf } from "./loops.js";
import { askSet, elementFor, isSet, isSetName, newSet, runSet, type SetName, type SetValue } from "./sets.js";
import type { Expression, ExpressionOf } from "./syntax.js";
import { isTupleValue } from "./tuples.js";
import { listOf, type ValueType } from "./types.js";

/** Whether CPython knows the value before the program runs. */
function isConstant(expression: Expression): boolean {
  switch (expression.kind) {
    case "int":
    case "float":
    case "bool":
    case "str":
    case "none":
      return true;
    case "negate":
      return isConstant(expression.operand);
    case "arithmetic":
      return isConstant(expression.left) && isConstant(expression.right);
    case "tuple":
      return expression.elements.every(isConstant);
    default:
      return false;
  }
}

export function lowerSet(body: PythonBody, at: ExpressionOf<"set">, expected?: ValueType): PythonValue {
  const { elements, isIterated } = at;
  if (elements.length > MAX_ELEMENTS) refuse(`a set of more than ${MAX_ELEMENTS} elements is not supported`, at);
  const wanted = expected && isSet(expected) ? expected : undefined;
  const { type, values } = alike(body, elements, wanted?.element);
  const set = newSet(body, wanted ?? lengthened(body.module, body.module.setOf("set", type, at), at));
  // The order of the elements shows that CPython makes this one from another one.
  const isKnown = elements.every(isConstant);
  if (!isKnown || (elements.length < 3 && !isIterated)) {
    for (const value of values) runSet(body, "add", [set, value], at);
    return set;
  }
  runSet(body, "_folded", [set, newList(body, listOf(type), values)], at);
  return isIterated ? set : askSet(body, "copy", [set], at);
}

/** `set(values)` or `frozenset(values)`; undefined for another call. */
export function setCall(body: PythonBody, at: ExpressionOf<"call">, expected?: ValueType): PythonValue | undefined {
  if (at.callee.kind !== "name" || body.isOwnName(at.callee.name)) return undefined;
  const { name } = at.callee;
  if (!isSetName(name)) return undefined;
  const [values, more] = at.args;
  if (more || at.keywords.length) refuse(`${name}() takes at most one argument`, at);
  const wanted = expected && isSet(expected) ? expected.element : undefined;
  const setOfElements = (element: ValueType) => {
    const type = body.module.setOf(name, element, at);
    return wanted ? type : lengthened(body.module, type, at);
  };
  if (isEmptySet(at)) {
    const [element] =
      (wanted ? [wanted] : typesInside(body, at, 1)) ??
      refuse(`an empty set needs a type: name: ${name}[int] = ${name}()`, at);
    return newSet(body, setOfElements(element!));
  }
  if (isGenerator(values!)) {
    const type = wanted && body.module.setOf("set", wanted, at);
    return named(body, name, comprehension(body, { ...values!, result: "set" }, type) as SetValue, at);
  }
  const given = valuesFrom(body, values!, wanted);
  const element = wanted ?? elementOf(given.type) ?? refuse(`a set of ${given.type} is not supported`, at);
  const set = newSet(body, setOfElements(element));
  runSet(body, "update", [set, given], at);
  return set;
}

/** The new set `set` under the type `name`: both have the same parts. */
const named = (body: PythonBody, name: SetName, set: SetValue, at: ExpressionOf<"call">): PythonValue => ({
  type: body.module.setOf(name, set.type.element, at),
  id: set.id,
});

/** The value of `expression`, which gives elements of a set, for the code of `set-code.ts`. */
function valuesFrom(body: PythonBody, expression: Expression, element: ValueType | undefined): PythonValue {
  if (isGenerator(expression)) return comprehension(body, { ...expression, result: "list" });
  const value =
    element && (expression.kind === "list" || isEmpty(expression))
      ? body.value(expression, isEmptySet(expression) ? body.module.setOf("set", element, expression) : listOf(element))
      : lowerOnce(body, expression);
  return hasAny(value) || isTupleValue(value) ? iterableOf(body, value, expression) : value;
}

type Method = (body: PythonBody, set: SetValue, args: readonly PythonValue[], at: ExpressionOf<"call">) => unknown;

const run =
  (name: string): Method =>
  (body, set, args, at) =>
    runSet(body, name, [set, ...args], at);

/** The method that does what the function `name` does with one argument after the other. */
const withEach =
  (name: string): Method =>
  (body, set, args, at) => {
    for (const arg of args) runSet(body, name, [set, arg], at);
  };

const copied: Method = (body, set, _, at) => (set.type.name === "frozenset" ? set : askSet(body, "copy", [set], at));

const common: Method = (body, set, args, at) =>
  args.reduce((left, right) => askSet(body, "_intersection", [left, right], at), set as PythonValue);

const METHODS: Readonly<Record<string, Method>> = {
  copy: copied,
  union: (body, set, args, at) => {
    const result = askSet(body, "copy", [set], at);
    for (const arg of args) runSet(body, "_add_all", [result, set, arg], at);
    return result;
  },
  intersection: (body, set, args, at) => (args.length ? common(body, set, args, at) : copied(body, set, args, at)),
  difference: (body, set, [first, ...others], at) => {
    if (!first) return copied(body, set, [], at);
    const result = askSet(body, "_difference", [set, first], at);
    withEach("difference_update")(body, result as SetValue, others, at);
    return result;
  },
  symmetric_difference: run("symmetric_difference"),
  issubset: run("issubset"),
  issuperset: run("issuperset"),
  isdisjoint: run("isdisjoint"),
};

/** Those of a set that is not frozen. */
const CHANGING: Readonly<Record<string, Method>> = {
  add: run("add"),
  discard: run("discard"),
  remove: run("remove"),
  pop: run("pop"),
  clear: run("clear"),
  update: withEach("update"),
  intersection_update: (body, set, args, at) => {
    if (args.length) runSet(body, "_become", [set, common(body, set, args, at) as PythonValue], at);
  },
  difference_update: withEach("difference_update"),
  symmetric_difference_update: run("symmetric_difference_update"),
};

const TAKING_ELEMENT: ReadonlySet<string> = new Set(["add", "discard", "remove"]);
const TAKING_NOTHING: ReadonlySet<string> = new Set(["clear", "copy", "pop"]);
const TAKING_ANY_NUMBER: ReadonlySet<string> = new Set([
  "difference",
  "difference_update",
  "intersection",
  "intersection_update",
  "union",
  "update",
]);

/** The call `at` of the method `name` of `set`; undefined if it returns None. */
export function callSetMethod(
  body: PythonBody,
  set: SetValue,
  name: string,
  at: ExpressionOf<"call">,
): PythonValue | undefined {
  refuseKeywords(at);
  const { type } = set;
  const methods = type.name === "set" && Object.hasOwn(CHANGING, name) ? CHANGING : METHODS;
  if (!Object.hasOwn(methods, name)) refuse(`the method '${name}' of ${type} is not supported`, at);
  const wanted = TAKING_NOTHING.has(name) ? 0 : 1;
  if (!TAKING_ANY_NUMBER.has(name) && at.args.length !== wanted)
    refuse(`${name}() takes ${wanted ? "one argument" : "no arguments"}, not ${at.args.length}`, at);
  const [first, more] = at.args;
  if (name === "update" && first && !more && isGenerator(first)) {
    // As in Python, the set grows with each value, which the code for the next one can see.
    eachOf(body, first, type.element, (value) => runSet(body, "add", [set, elementFor(body, set, value, first)], at));
    return undefined;
  }
  const args = at.args.map((arg) =>
    TAKING_ELEMENT.has(name)
      ? elementFor(body, set, body.value(arg, type.element), arg)
      : valuesFrom(body, arg, type.element),
  );
  return methods[name]!(body, set, args, at) as PythonValue | undefined;
}
