// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Values of a known type as objects and back. A number or a text is copied, so it is another object each time. */
import type { IrValueId } from "../../../ir/core/nodes.js";
import type { PythonBody, PythonValue } from "../body.js";
import { isInstance } from "../classes.js";
import { PythonCompileError, refuse } from "../diagnostics.js";
import { isOptional, isOptionalValue, mapped } from "../optionals.js";
import type { Node } from "../syntax.js";
import { INTEGER, isInt, isScalar, OBJECT, type ScalarType, type ValueType, partsOf } from "../types.js";
import { elementsOf, isTuple, isTupleValue } from "../tuples.js";
import { eachArm, isAny, isUnion, isUnionValue } from "../unions.js";
import { TRANSLATE_AGAIN } from "./knowledge.js";
import { tuple } from "./operations.js";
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

/** Whether a copy of a value of `type` is as good as the value: nothing can change it. */
const isCopied = (type: ValueType): boolean =>
  !isAny(type) &&
  (typeof type === "string" || ((isTuple(type) || isOptional(type) || isUnion(type)) && partsOf(type).every(isCopied)));

const hasInstances = (type: ValueType): boolean => isInstance(type) || partsOf(type).some(hasInstances);

/** The value as an object. */
export function boxed(body: PythonBody, value: PythonValue, at: Node): PythonValue {
  const { type, source, place } = value;
  const objects =
    (isInt(type) ? body.runtime : body.objects) ?? refuse("an object in a generator is not supported yet", at);
  if (type === OBJECT) return value;
  if (type === INTEGER && !value.range) return objects.object(body, "js2_object_of_integer", value.id);
  if (type === INTEGER) return boxed(body, { ...value, type: "int" }, at);
  if (isCopied(type)) return copied(body, objects, value, at);
  const refusal = `a value of type ${type} cannot be used as an object yet`;
  // Then nothing that holds it can be an object either.
  if (hasInstances(type)) refuse(refusal, at);
  const { knowledge } = objects;
  if (isAny(type) && knowledge.makeAnyObject()) throw TRANSLATE_AGAIN;
  // A copy would not see what changes the original, so what holds it has to hold an object from the start.
  if (place) return knowledge.openTypeOf(place).decide(OBJECT);
  const isNew =
    source?.kind === "name"
      ? body.holdObject(source.name)
      : source && knowledge.refuseTypes(source, new PythonCompileError(refusal, at.position));
  if (isNew) throw TRANSLATE_AGAIN;
  return refuse(refusal, at);
}

function copied(body: PythonBody, objects: ObjectRuntime, value: PythonValue, at: Node): PythonValue {
  const { type } = value;
  const inside = (part: PythonValue): IrValueId => copied(body, objects, part, at).id;
  if (isOptionalValue(value)) return mapped(body, value, OBJECT, inside, () => objects.none(body).id);
  if (isUnionValue(value)) return eachArm(body, value, OBJECT, inside);
  if (isTupleValue(value))
    return tuple(
      body,
      value.type.elements.map((_, index) => copied(body, objects, elementsOf(body, value)(index), at)),
    );
  return BOX[type as ScalarType](body, objects, value);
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
  const hasNoIdentity = ({ type }: PythonValue): boolean => type !== "bool" && isCopied(type);
  if (values.some(hasNoIdentity) && !values.some(isSingle))
    refuse("'is' between numbers or texts is not supported", at);
}

/** The number that `value` is for a function of `math`. */
export const numberOfObject = (body: PythonBody, value: PythonValue): PythonValue =>
  body.callPrelude("_number_of_object", value);

/** A copy of the object, for code that takes any value and does not change it. */
export const anyOfObject = (body: PythonBody, value: PythonValue): PythonValue =>
  body.callPrelude("_any_of_object", value);

/** The object as a value of the type that the program declares for it. Another object raises a TypeError. */
export function unboxed(body: PythonBody, value: PythonValue, type: ValueType, at: Node): PythonValue {
  if (isAny(type) && body.runtime!.knowledge.makeAnyObject()) throw TRANSLATE_AGAIN;
  if (typeof type !== "string" || !isScalar(type)) return refuse(`an object cannot be used as a ${type} yet`, at);
  return body.callPrelude(UNBOX[type], value);
}
