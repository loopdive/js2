// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The text of every value: `str(value)` and `repr(value)`. */
import type { IrValueId } from "../../ir/core/nodes.js";
import type { PythonBody, PythonValue } from "./body.js";
import { type InstanceType, isInstance } from "./classes.js";
import { refuse } from "./diagnostics.js";
import { type InstanceValue, isNotNone, isPresent, present } from "./instances.js";
import type { PythonFunction } from "./module.js";
import { asFloat, intConstant, rangeOf } from "./numbers.js";
import { numberText } from "./runtime-calls.js";
import type { Node } from "./syntax.js";
import { isList, type ListType, type ScalarType, STRING, type ValueType } from "./types.js";

const REPR = ["__repr__"];
const STR = ["__str__", ...REPR];

export const textOf = (body: PythonBody, value: PythonValue, at: Node): IrValueId =>
  value.type === "str" ? value.id : textBy(STR, body, value, at);
export const reprOf = (body: PythonBody, value: PythonValue, at: Node): IrValueId => textBy(REPR, body, value, at);

/** `methods`: those that can give an instance its text, the first choice first. */
function textBy(methods: readonly string[], body: PythonBody, value: PythonValue, at: Node): IrValueId {
  const { type } = value;
  if (isInstance(type)) return instanceText(body, { ...value, type }, textMethod(type, methods, at), at);
  if (!isList(type)) return SCALAR_TEXTS[type](body, value, at);
  requireElementText(body, type, at);
  return body.callListPrelude("_list_text", { ...value, type }).id;
}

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

/** The formats of a number that is only known at run time: `6`, `6d`, `.4f` and `8.4f`. */
const NUMBER_FORMAT = /^([1-9]\d*)?(?:d|\.(\d|1\d)f)?$/;

export const isNumberFormat = (spec: string, type: string): boolean => {
  const [, , digits] = NUMBER_FORMAT.exec(spec) ?? [];
  return type === "float" ? digits !== undefined : type === "int" && NUMBER_FORMAT.test(spec);
};

/** `format(value, spec)`. */
export function formattedText(body: PythonBody, value: PythonValue, spec: string, at: Node): IrValueId {
  if (!isNumberFormat(spec, String(value.type))) refuse(`the format '${spec}' of a ${value.type} is not supported`, at);
  const [, size, digits] = NUMBER_FORMAT.exec(spec)!;
  const id =
    digits === undefined
      ? textOf(body, value, at)
      : body.callPrelude("_fixed_text", asFloat(body, value), intConstant(body, Number(digits))).id;
  return size === undefined
    ? id
    : body.callPrelude("_right_aligned", { type: "str", id }, intConstant(body, Number(size))).id;
}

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
