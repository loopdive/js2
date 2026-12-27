// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The expressions that make an object of CPython out of their parts. */
import type { PythonBody, PythonValue } from "../body.js";
import { refuse } from "../diagnostics.js";
import type { Expression, ExpressionOf } from "../syntax.js";
import { callBuiltin, dict, formatted, list, slice, text, tuple } from "./operations.js";

/** Translates an expression whose value has to be an object. */
export type LowerObject = (expression: Expression) => PythonValue;
export type Display<K extends Expression["kind"]> = (
  body: PythonBody,
  at: ExpressionOf<K>,
  lowerObject: LowerObject,
) => PythonValue;

export const lowerObjectList: Display<"list"> = (body, { elements }, lowerObject) =>
  list(body, elements.map(lowerObject));

export const lowerTuple: Display<"tuple"> = (body, { elements }, lowerObject) => tuple(body, elements.map(lowerObject));

export const lowerSet: Display<"set"> = (body, { elements }, lowerObject) =>
  callBuiltin(body, "set", { values: [tuple(body, elements.map(lowerObject))], named: [] });

export const lowerDict: Display<"dict"> = (body, { entries }, lowerObject) =>
  dict(
    body,
    entries.map(({ key, value }) => () => ({
      key: lowerObject(key ?? refuse("'**' in a dictionary is not supported", value)),
      value: lowerObject(value),
    })),
  );

export const lowerSlice: Display<"slice"> = (body, { start, stop, step }, lowerObject) =>
  slice(
    body,
    [start, stop, step].map((bound) => (bound ? lowerObject(bound) : body.objects!.none(body))),
  );

export const lowerFormatted: Display<"formatted"> = (body, at, lowerObject) => {
  const { value, conversion, spec } = at;
  if (conversion === "a") refuse("'!a' in an f-string is not supported", at);
  const given = lowerObject(value);
  const converted = conversion ? text(body, given, conversion === "r") : given;
  return formatted(body, converted, lowerObject(spec));
};
