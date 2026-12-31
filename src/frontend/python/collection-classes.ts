// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Calls of `dict` and of the classes of `collections`. */
import { boundArguments } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { newCounter } from "./counters.js";
import { newDefaultDict } from "./default-dictionaries.js";
import { dequeCall } from "./deque-methods.js";
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import { type DictName, type DictType, isDict, newDict } from "./dictionaries.js";
import { emptyDictType } from "./empty-literals.js";
import type { GenericFunction } from "./generic.js";
import type { Expression, ExpressionOf, Node } from "./syntax.js";
import { entriesFrom, filled, typeOfEntries } from "./dictionary-entries.js";
import type { ValueType } from "./types.js";

/** `expected` if that is the class `name`. One of another class would lose what the program can see of its own. */
function wantedAs(name: DictName, expected: ValueType | undefined, at: Node): DictType | undefined {
  if (!expected || !isDict(expected)) return undefined;
  if (expected.name === name) return expected;
  return refuse(`a ${name} cannot take the place of a ${expected}: declare it as ${name}[…]`, at);
}

/** The call `at` of the class `generic` of `collections`. */
export function classCall(
  body: PythonBody,
  generic: GenericFunction,
  at: ExpressionOf<"call">,
  expected: ValueType | undefined,
): PythonValue {
  const { name, parameters } = generic.definition;
  if (name === "deque") return dequeCall(body, generic, at, expected);
  const given = boundArguments(name, parameters, at, (value) => value).map((value, index) =>
    value === parameters[index]!.standard ? undefined : value,
  );
  if (name === "Counter") return newCounter(body, given[0], wantedAs(name, expected, at), at);
  const [factory, entries] = given;
  const wanted = wantedAs("defaultdict", expected, at);
  if (!entries) return newDefaultDict(body, factory, wanted, at);
  const values = entriesFrom(body, entries, wanted);
  return filled(
    body,
    newDefaultDict(body, factory, wanted ?? typeOfEntries(body, "defaultdict", values, at), at),
    values,
    at,
  );
}

/** `dict(…)`; undefined for another call. */
export function dictCall(body: PythonBody, at: ExpressionOf<"call">, expected?: ValueType): PythonValue | undefined {
  const { callee, args, keywords, position } = at;
  if (callee.kind !== "name" || callee.name !== "dict" || body.isOwnName("dict")) return undefined;
  const [entries, more] = args;
  if (more || (entries && keywords.length)) refuse("dict() takes a value or names here", at);
  if (keywords.length)
    return body.value(
      derived(at, () => literalOf(keywords, position)),
      expected,
    );
  const wanted = wantedAs("dict", expected, at);
  if (!entries) return newDict(body, wanted ?? emptyDictType(body, at));
  const values = entriesFrom(body, entries, wanted);
  return filled(body, newDict(body, wanted ?? typeOfEntries(body, "dict", values, at)), values, at);
}

/** `dict(a=1)` as `{"a": 1}` */
function literalOf(keywords: ExpressionOf<"call">["keywords"], position: Node["position"]): Expression {
  const entries = keywords.map(({ name, value }) => ({
    key: { kind: "str", value: name ?? refuse("'**' in a call is not supported", value), position } as const,
    value,
  }));
  return { kind: "dict", entries, position };
}
