// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The text of every value: `str(value)` and `repr(value)`. */
import type { IrValueId } from "../../ir/core/nodes.js";
import type { PythonBody, PythonValue } from "./body.js";
import { type InstanceType, isInstance } from "./classes.js";
import { refuse } from "./diagnostics.js";
import { type InstanceValue, isNotNone, isPresent, present } from "./instances.js";
import type { PythonFunction } from "./module.js";
import { rangeOf } from "./numbers.js";
import { boxed } from "./objects/conversions.js";
import { text } from "./objects/operations.js";
import { numberText } from "./runtime-calls.js";
import type { Node } from "./syntax.js";
import { isList, type ListType, OBJECT, type ScalarType, STRING, type ValueType } from "./types.js";

const REPR = ["__repr__"];
const STR = ["__str__", ...REPR];

export const textOf = (body: PythonBody, value: PythonValue, at: Node): IrValueId =>
  value.type === "str" ? value.id : textBy(STR, body, value, at);
export const reprOf = (body: PythonBody, value: PythonValue, at: Node): IrValueId => textBy(REPR, body, value, at);

/** `methods`: those that can give an instance its text, the first choice first. */
function textBy(methods: readonly string[], body: PythonBody, value: PythonValue, at: Node): IrValueId {
  const { type } = value;
  if (isInstance(type)) return instanceText(body, { ...value, type }, textMethod(type, methods, at), at);
  if (!body.objects || !needsQuotes(type)) {
    if (typeof type === "string") return SCALAR_TEXTS[type](body, value, at);
    if (isList(type)) {
      requireElementText(body, type, at);
      return body.callListPrelude("_list_text", { ...value, type }).id;
    }
  }
  return objectText(body, value, methods === REPR, at);
}

function objectText(body: PythonBody, value: PythonValue, isRepr: boolean, at: Node): IrValueId {
  return body.callPrelude("_text_of_object", text(body, boxed(body, value, at), isRepr)).id;
}

/** A text itself is only looked at here for its `repr`. */
const needsQuotes = (type: ValueType): boolean => type === "str" || (isList(type) && needsQuotes(type.element));

const SCALAR_TEXTS: Readonly<Record<ScalarType, (body: PythonBody, value: PythonValue, at: Node) => IrValueId>> = {
  str: (_body, _value, at) => refuse(NO_REPR_OF_STR, at),
  int: (body, value) => {
    const { min, max } = rangeOf(value);
    return min === max ? body.builder.emitStringConst(String(min)) : numberText(body, value.id);
  },
  bool: ({ builder }, { id }) =>
    builder.emitIfElseValue(
      id,
      () => builder.emitStringConst("True"),
      () => builder.emitStringConst("False"),
      STRING,
    ),
  float: (body, value) => body.callPrelude("_float_text", value).id,
};

const NO_REPR_OF_STR = "the text of a str with its quotes, as in a list, is not supported";

function textMethod(type: InstanceType, names: readonly string[], at: Node): PythonFunction {
  for (const name of names) {
    const method = type.method(name);
    if (method) return method;
  }
  return refuse(`${type} has no ${names.at(-1)}, and its address is no text to rely on`, at);
}

function instanceText(body: PythonBody, value: InstanceValue, method: PythonFunction, at: Node): IrValueId {
  const text = (): IrValueId => body.call(method, [present(body, value)], at)!.id;
  const none = (): IrValueId => body.builder.emitStringConst("None");
  return isPresent(body, value) ? text() : body.choose("str", isNotNone(body, value), text, none).id;
}

/** The prelude asks for the text of each element, at no place in the program: here is the one that needs it. */
function requireElementText(body: PythonBody, { element }: ListType, at: Node): void {
  if (isList(element)) requireElementText(body, element, at);
  else if (element === "str") refuse(NO_REPR_OF_STR, at);
  else if (isInstance(element)) body.useOfCallee(textMethod(element, REPR, at), at);
}

/** Whether code of the program gives values of this type their text. */
export const hasOwnText = (type: ValueType): boolean => isInstance(type) || (isList(type) && hasOwnText(type.element));
