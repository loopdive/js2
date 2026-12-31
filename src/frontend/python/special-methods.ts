// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { PythonBody, PythonValue } from "./body.js";
import { isInstance, SPECIAL_METHODS } from "./classes.js";
import { isPresent, present } from "./instances.js";
import type { PythonFunction } from "./module.js";
import { boxed, unboxed } from "./objects/conversions.js";
import type { Node } from "./syntax.js";
import { textConstant } from "./constants.js";
import { NUMBER_METHODS, numberResultError } from "./number-calls.js";
import { floatConstant, numberOf } from "./numbers.js";
import { nameOf } from "./type-names.js";
import { isOptional } from "./optionals.js";
import { isInt, OBJECT, type ValueType } from "./types.js";
import { isUnion } from "./unions.js";

/** An explicit base only accepts __index__. A conversion tries its own method first. */
export function numericMethod(
  body: PythonBody,
  value: PythonValue,
  role: "int" | "float" | "base",
  at: Node,
): PythonValue | undefined {
  const { type } = value;
  if (!isInstance(type)) return undefined;
  const method = (role === "base" ? undefined : type.special(`__${role}__`)) ?? type.special("__index__");
  if (!method) return undefined;
  const instance = { ...value, type };
  if (!isPresent(body, instance)) {
    const message =
      role === "base"
        ? "'NoneType' object cannot be interpreted as an integer"
        : role === "int"
          ? "int() argument must be a string, a bytes-like object or a real number, not 'NoneType'"
          : "float() argument must be a string or a real number, not 'NoneType'";
    body.failIf(body.builder.emitRefIsNull(value.id), "_conversion_error", message);
  }
  const result = body.call(method, [present(body, instance)], at);
  const name = method.definition.name;
  const wanted = NUMBER_METHODS.get(name)!;
  if (result) {
    if (result.type === wanted) return result;
    if (wanted === "int" && (result.type === "bool" || isInt(result.type))) return numberOf(body, result);
    if (result.type === OBJECT || isUnion(result.type) || isOptional(result.type))
      return unboxed(body, boxed(body, result, at), wanted, at);
  }
  const message = numberResultError(name, type.definition.name, result ? nameOf(result.type) : "NoneType");
  body.runPrelude("_conversion_error", textConstant(body, message));
  return { type: wanted, id: floatConstant(body, 0) };
}

/** What the special method `callee` answers, which has to be of the type that Python needs. */
export function callSpecial(
  body: PythonBody,
  callee: PythonFunction,
  args: readonly PythonValue[],
  at: Node,
): PythonValue {
  const result = body.call(callee, args, at)!;
  const wanted = SPECIAL_METHODS.get(callee.definition.name) as ValueType;
  return result.type === wanted ? result : unboxed(body, boxed(body, result, at), wanted, at);
}
