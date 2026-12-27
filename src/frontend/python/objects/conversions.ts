// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Values of a known type as objects and back. A number or a text is copied, so it is another object each time. */
import type { PythonBody, PythonValue } from "../body.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { isScalar, OBJECT, type ScalarType, type ValueType } from "../types.js";
import { TRANSLATE_AGAIN } from "./knowledge.js";
import type { ObjectRuntime } from "./runtime.js";

type Conversion = (body: PythonBody, objects: ObjectRuntime, value: PythonValue) => PythonValue;

const BOX: Readonly<Record<ScalarType, Conversion>> = {
  int: (body, objects, { id, range }) =>
    range && range.min === range.max ? objects.number(body, "int", range.min) : objects.object(body, "js2_int", id),
  float: (body, objects, { id, literal }) =>
    typeof literal === "number"
      ? objects.number(body, "float", literal)
      : objects.object(body, "PyFloat_FromDouble", id),
  // Neither True nor False counts its references.
  bool: (body, objects, { id }) => ({ type: OBJECT, id: objects.call(body, "js2_bool", id) }),
  str: (body, objects, value) =>
    typeof value.literal === "string" ? objects.text(body, value.literal) : body.callPrelude("_object_of_text", value),
};

/** The value as an object. */
export function boxed(body: PythonBody, value: PythonValue, at: Node): PythonValue {
  const objects = body.objects!;
  const { type, source } = value;
  if (type === OBJECT) return value;
  if (typeof type === "string") return BOX[type](body, objects, value);
  // A copy would not see what changes the original, so what holds it has to hold an object from the start.
  if (source?.kind === "name" ? body.holdObject(source.name) : source && objects.knowledge.addExpression(source))
    throw TRANSLATE_AGAIN;
  return refuse(`a value of type ${type} cannot be used as an object yet`, at);
}

const UNBOX: Readonly<Record<ScalarType, string>> = {
  int: "_int_of_object",
  float: "_float_of_object",
  bool: "_bool_of_object",
  str: "_str_of_object",
};

/** Refuse `is` for a copy: Python answers it by how it stores numbers and texts. */
export function requireIdentity(values: readonly PythonValue[], at: Node): void {
  const isSingle = ({ type, source }: PythonValue): boolean => type === "bool" || source?.kind === "none";
  const isCopied = ({ type }: PythonValue): boolean => type === "int" || type === "float" || type === "str";
  if (values.some(isCopied) && !values.some(isSingle)) refuse("'is' between numbers or texts is not supported", at);
}

/** The number that `value` is for a function of `math`. */
export const numberOfObject = (body: PythonBody, value: PythonValue): PythonValue =>
  body.callPrelude("_number_of_object", value);

/** The object as a value of the type that the program declares for it. Another object raises a TypeError. */
export function unboxed(body: PythonBody, value: PythonValue, type: ValueType, at: Node): PythonValue {
  if (typeof type !== "string" || !isScalar(type)) return refuse(`an object cannot be used as a ${type} yet`, at);
  return body.callPrelude(UNBOX[type], value);
}
