// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The expressions that make an object of CPython out of their parts. */
import type { PythonBody, PythonValue } from "../body.js";
import { forClauses } from "../comprehensions.js";
import { refuse } from "../diagnostics.js";
import type { Expression, ExpressionOf } from "../syntax.js";
import { textOf } from "../texts.js";
import { OBJECT } from "../types.js";
import { boxed } from "./conversions.js";
import {
  arithmetic,
  callBuiltin,
  callMethod,
  dict,
  formatted,
  list,
  setItem,
  slice,
  text,
  tuple,
} from "./operations.js";

/** Translates an expression whose value has to be an object. */
export type LowerObject<K extends Expression["kind"]> = (body: PythonBody, at: ExpressionOf<K>) => PythonValue;

/** The values of `expressions` as objects. */
export const objectsOf = (body: PythonBody, expressions: readonly Expression[]): readonly PythonValue[] =>
  expressions.map((each) => body.value(each, OBJECT));

export const lowerList: LowerObject<"list"> = (body, { elements }) => list(body, objectsOf(body, elements));

export const lowerTuple: LowerObject<"tuple"> = (body, { elements }) => tuple(body, objectsOf(body, elements));

export const lowerSet: LowerObject<"set"> = (body, { elements }) =>
  callBuiltin(body, "set", { values: [tuple(body, objectsOf(body, elements))], named: [] });

export const lowerDict: LowerObject<"dict"> = (body, { entries }) =>
  dict(
    body,
    entries.map(({ key, value }) => () => ({
      key: body.value(key ?? refuse("'**' in a dictionary is not supported", value), OBJECT),
      value: body.value(value, OBJECT),
    })),
  );

export const lowerSlice: LowerObject<"slice"> = (body, { start, stop, step }) =>
  slice(
    body,
    [start, stop, step].map((bound) => (bound ? body.value(bound, OBJECT) : body.runtime!.none(body))),
  );

const lowerFormatted: LowerObject<"formatted"> = (body, at) => {
  const { value, conversion, spec } = at;
  if (conversion === "a") refuse("'!a' in an f-string is not supported", at);
  const given = body.value(value, OBJECT);
  const converted = conversion ? text(body, given, conversion === "r") : given;
  return formatted(body, converted, body.value(spec, OBJECT));
};

/** An f-string, which can have characters that a `str` of the typed translation cannot. */
export const lowerFormat: LowerObject<"format"> = (body, at) => {
  const { parts } = at;
  const texts = parts.map((part): PythonValue => {
    if (part.kind === "formatted") return lowerFormatted(body, part);
    const value = body.value(part);
    if (value.type === OBJECT) return text(body, value, false);
    const literal = value.type === "str" ? value.literal : undefined;
    return boxed(body, { type: "str", id: textOf(body, value, part), literal }, part);
  });
  return texts.reduce((left, right) => arithmetic(body, "+", left, right, at));
};

const EMPTY: Readonly<Record<ExpressionOf<"comprehension">["result"], (body: PythonBody) => PythonValue>> = {
  list: (body) => list(body, []),
  // For what takes all values before any other code runs.
  generator: (body) => list(body, []),
  set: (body) => callBuiltin(body, "set", { values: [], named: [] }),
  dict: (body) => dict(body, []),
};

export const lowerComprehension: LowerObject<"comprehension"> = (body, { result, key, element, clauses, ...at }) => {
  const { builder } = body;
  const made = EMPTY[result](body);
  const loops = builder.collectBodyInstrs(() =>
    forClauses(body, clauses, () => {
      const place = key && body.value(key, OBJECT);
      const value = body.value(element, OBJECT);
      if (place) setItem(body, made, place, value);
      else callMethod(body, made, result === "set" ? "add" : "append", { values: [value], named: [] }, at);
    }),
  );
  builder.emitLabeledBlock({ label: builder.freshLoopLabel(), body: loops });
  return made;
};
