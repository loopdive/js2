// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a program does with iterators, beside loops: the functions of `iterables.ts`, `iter` and `next`. */
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { constantTuple, onlyElement } from "./constant-tuples.js";
import { comprehension, isGenerator, quantified } from "./comprehensions.js";
import { dictIterator, isDict, isView } from "./dictionaries.js";
import { dequeIterator, isDeque } from "./deques.js";
import { newList } from "./lists.js";
import { refuse } from "./diagnostics.js";
import { callGeneric, callInstance, type GenericFunction } from "./generic.js";
import { advance, current, elementOf, isIteratorValue, type IteratorValue } from "./iterators.js";
import { isInstance } from "./classes.js";
import { isLongTupleValue, tupleFrom, readable } from "./long-tuples.js";
import { boxed, isOptional } from "./optionals.js";
import { calleeInLibrary } from "./library-calls.js";
import { boundArguments } from "./arguments.js";
import { FUNCTOOLS_MODULE, isOwnCode, ITERABLES_MODULE, usesIterators } from "./library.js";
import { noteUsedNow } from "./lambda-type.js";
import { isLambdaValue } from "./lambdas.js";
import { callOf, iterableOf, iterated, rangeArguments } from "./loops.js";
import { isEmpty, typeBy } from "./literals.js";
import type { PythonModule } from "./module.js";
import { intConstant } from "./numbers.js";
import { lengthened } from "./open-types.js";
import { calculatedExactly } from "./objects/integers.js";
import type { Expression, ExpressionOf, Node } from "./syntax.js";
import { elementsOf, isTupleValue } from "./tuples.js";
import { irTypeOf, isList, listOf } from "./types.js";

const iterables = ({ module }: PythonBody) => module.library(ITERABLES_MODULE)!;

/** An iterator over the values of `value`. */
export function iteratorOf(body: PythonBody, value: PythonValue, at: Node): IteratorValue {
  if (isIteratorValue(value)) return value;
  const iterable = iterableOf(body, value, at);
  if (isIteratorValue(iterable)) return iterable;
  if (!elementOf(iterable.type)) refuse(`the values of ${value.type} one after the other are not supported`, at);
  return callInstance(body, iterables(body).generic("_iterate")!, [iterable], at) as IteratorValue;
}

/** The value of `expression` for code that takes its values once: a range is an iterator here. */
export function lowerOnce(body: PythonBody, expression: Expression): PythonValue {
  const range = callOf(body, expression, "range");
  return range ? iteratorOfRange(body, range, "_range") : body.value(iterated(expression));
}

/** The same with an iterator for a dictionary too. */
export function lowerIterable(body: PythonBody, expression: Expression): PythonValue {
  const value = lowerOnce(body, expression);
  return iterableOf(body, value, expression);
}

const iteratorOfRange = (body: PythonBody, range: ExpressionOf<"call">, name: string): PythonValue =>
  callInstance(body, iterables(body).generic(name)!, rangeArguments(body, range), range)!;

/**
 * The value of `expression` for the code of a module of the library. A range, which no code can change, is a list there,
 * and an iterator for the modules that use iterators; the rest of our own code would show what it is.
 */
export function lowerForLibrary(body: PythonBody, expression: Expression, { name }: PythonModule): PythonValue {
  const range = callOf(body, expression, "range");
  const isAboutIterables = usesIterators(name);
  if (!range || (isOwnCode(name) && !isAboutIterables))
    return body.value(expression, isEmpty(body, expression) ? body.module.any : undefined);
  const once = iteratorOfRange(body, range, "_range");
  return isAboutIterables ? once : callInstance(body, iterables(body).generic("list")!, [once], range)!;
}

/** The names in `iterables.ts` of functions that Python writes with any number of arguments. */
const BY_COUNT: Readonly<Record<string, (count: number) => string>> = {
  zip: (count) => `_zip${count}`,
  map: (count) => `_map${count - 1}`,
  min: (count) => (count === 1 ? "_least" : ""),
  max: (count) => (count === 1 ? "_greatest" : ""),
};

/** The functions that take all values before they do anything else. */
const TAKING_ALL: ReadonlySet<string> = new Set(["list", "max", "min", "sorted", "sum"]);

type Call = (body: PythonBody, at: ExpressionOf<"call">) => PythonValue;

const nextOf: Call = (body, at) => {
  const [of, standard, more] = at.args;
  const iterator = of && body.value(of);
  if (!iterator || more || at.keywords.length || !isIteratorValue(iterator))
    return refuse("next takes an iterator and a value for its end", at);
  const element = iterator.type.element!;
  if (!standard) {
    if (!body.module.canHandle)
      refuse("next without a value for the end is not supported in a file that imports from another one", at);
    const { builder } = body;
    const ended = builder.emitUnary("i32.eqz", advance(body, iterator).id, irTypeOf("bool"));
    body.failIf(ended, "_no_next");
    return current(body, iterator);
  }
  const isNone = standard.kind === "none" && !isInstance(element);
  const type = isNone ? body.module.optionalOf(element) : element;
  const instead = body.valueAs(standard, type, "the value for the end");
  const next = (): PythonValue => current(body, iterator);
  return body.choose(
    type,
    advance(body, iterator).id,
    () => (isOptional(type) ? boxed(body, type, next()) : next()).id,
    () => instead.id,
  );
};

/** The function that `arg`, all of whose values are taken now, calls with each of them. */
const noteTakenNow = (body: PythonBody, arg: Expression): void =>
  noteUsedNow((callOf(body, arg, "map") ?? callOf(body, arg, "filter"))?.args[0]);

const tupleOf: Call = (body, at) => {
  const [of, more] = at.args;
  if (!of || more || at.keywords.length) return refuse("tuple takes one value here, and an empty tuple is ()", at);
  noteTakenNow(body, of);
  if (isGenerator(of)) return tupleFrom(comprehension(body, of) as ListValue);
  const value = lowerOnce(body, of);
  if (isTupleValue(value) || isLongTupleValue(value)) return value;
  const all = callInstance(body, iterables(body).generic("list")!, [iterableOf(body, value, at)], at);
  return tupleFrom(all as ListValue);
};

const OWN: Readonly<Record<string, Call>> = {
  tuple: tupleOf,
  iter: (body, at) => {
    const [of, more] = at.args;
    if (!of || more || at.keywords.length) return refuse("iter takes one value", at);
    return iteratorOf(body, lowerIterable(body, of), of);
  },
  next: nextOf,
  reversed: (body, at) => {
    const [of, more] = at.args;
    if (!of || more || at.keywords.length) return refuse("reversed takes one value", at);
    const range = callOf(body, of, "range");
    if (range) return iteratorOfRange(body, range, "_reversed_range");
    const value = readable(body.value(of));
    if (![isList, isDict, isView, isDeque].some((is) => is(value.type)) && value.type !== "str")
      refuse(`reversed() of ${value.type} is not supported`, at);
    const own = dictIterator(body, value, of, -1) ?? dequeIterator(body, value, of, true);
    return own ?? callInstance(body, iterables(body).generic("_reverse")!, [value], at)!;
  },
};

/** The functions that ask their arguments for an iterator before the first value. */
const ASKING_FIRST: ReadonlySet<string> = new Set(["filter", "map", "zip"]);

/** What the code of modules that use iterators can call. */
const INTERNAL: Readonly<Record<string, Call>> = {
  _advance: (body, at) => advance(body, body.value(at.args[0]!) as IteratorValue),
  _current: (body, at) => current(body, body.value(at.args[0]!) as IteratorValue),
  _tuple: constantTuple,
  _only: onlyElement,
  _empty: (body, at) => {
    const element = elementOf(typeBy(body, () => body.value(at.args[0]!))) ?? refuse("this is no iterable", at);
    return newList(body, lengthened(body.module, listOf(element), at), []);
  },
};

/** The call `at` of Python's own function `name`, if it is about iterators; undefined for another one. */
export function iterableCall(body: PythonBody, name: string, at: ExpressionOf<"call">): PythonValue | undefined {
  if (usesIterators(body.module.name) && Object.hasOwn(INTERNAL, name)) return INTERNAL[name]!(body, at);
  if (Object.hasOwn(OWN, name)) return OWN[name]!(body, at);
  const found = Object.hasOwn(BY_COUNT, name) ? BY_COUNT[name]!(at.args.length) : name.startsWith("_") ? "" : name;
  const generic = iterables(body).generic(found);
  if (!generic) return undefined;
  const [first] = at.args;
  if ((name === "any" || name === "all") && at.args.length === 1 && !at.keywords.length && isGenerator(first!))
    return quantified(body, first, name === "all");
  const compared = name === "sorted" && withComparison(body, at);
  if (compared) return callWithIterables(body, name, iterables(body).generic("_sorted_compared")!, compared);
  if (TAKING_ALL.has(name) || name === "any" || name === "all") for (const arg of at.args) noteTakenNow(body, arg);
  if (name === "sum" && body.objects && body.hasLongIntegers) return exactSum(body, at);
  return callWithIterables(body, name, generic, at);
}

/** `sum(…)` where nobody says that integers stay short. */
function exactSum(body: PythonBody, at: ExpressionOf<"call">): PythonValue {
  const sum = callWithIterables(body, "sum", iterables(body).generic("_sum_in_parts")!, at)!;
  if (!isTupleValue(sum)) return sum;
  const [high, low] = [0, 1].map(elementsOf(body, sum));
  return calculatedExactly(
    body,
    "+",
    [calculatedExactly(body, "*", [high!, intConstant(body, 2 ** 32)], at)!, low!],
    at,
  )!;
}

function callWithIterables(
  body: PythonBody,
  name: string,
  generic: GenericFunction,
  at: ExpressionOf<"call">,
): PythonValue | undefined {
  const asksFirst = ASKING_FIRST.has(name);
  return callGeneric(
    body,
    generic,
    at,
    (arg) => (TAKING_ALL.has(name) && isGenerator(arg) ? comprehension(body, arg) : lowerOnce(body, arg)),
    (value, index) => {
      if (isLambdaValue(value)) return value;
      if (asksFirst) return iteratorOf(body, value, at);
      return index === 0 ? iterableOf(body, value, at) : value;
    },
  );
}

/** `at` with `compare=function` in place of `key=cmp_to_key(function)`; undefined if it has no such key. */
function withComparison(body: PythonBody, at: ExpressionOf<"call">): ExpressionOf<"call"> | undefined {
  const { value: key } = at.keywords.find(({ name }) => name === "key") ?? {};
  if (key?.kind !== "call") return undefined;
  const { definition, module } = calleeInLibrary(body, key.callee) ?? {};
  if (module?.name !== FUNCTOOLS_MODULE || definition?.name !== "cmp_to_key") return undefined;
  const [compare] = boundArguments("cmp_to_key", definition.parameters, key, (value) => value);
  const keywords = at.keywords.map((each) => (each.value === key ? { name: "compare", value: compare! } : each));
  return { ...at, keywords };
}

/** `items.sort()`, where `items` has the value `list`. */
export function sort(body: PythonBody, items: Expression, list: PythonValue, at: ExpressionOf<"call">): void {
  if (at.args.length) refuse("sort() takes no positional arguments", at);
  const compared = withComparison(body, at);
  const generic = iterables(body).generic(compared ? "_sort_compared" : "_sort")!;
  callGeneric(body, generic, { ...(compared ?? at), args: [items] }, (arg) => (arg === items ? list : body.value(arg)));
}
