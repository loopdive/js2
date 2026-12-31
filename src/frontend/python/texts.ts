// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The text of every value: `str(value)` and `repr(value)`. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { askAny, hasAnyOutside } from "./any.js";
import type { PythonBody, PythonValue } from "./body.js";
import { type InstanceType, isInstance } from "./classes.js";
import { joined } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { type InstanceValue, isNotNone, isPresent, present } from "./instances.js";
import { isIterator } from "./iterators.js";
import { isLambda } from "./lambda-type.js";
import type { PythonFunction } from "./module.js";
import { rangeOf } from "./numbers.js";
import { numberText } from "./runtime-calls.js";
import { isOptional, isOptionalValue, mapped } from "./optionals.js";
import { eachArm, isAny, isUnion, isUnionValue } from "./unions.js";
import { askDict, isDict, isDictValue, isView } from "./dictionaries.js";
import { askSet, isSet, isSetValue } from "./sets.js";
import type { Node } from "./syntax.js";
import { elementsOf, isTuple, isTupleValue, type TupleValue } from "./tuples.js";
import { isList, type ScalarType, STRING, type ValueType } from "./types.js";

const REPR = ["__repr__"];
const STR = ["__str__", ...REPR];

export const textOf = (body: PythonBody, value: PythonValue, at: Node): IrValueId =>
  value.type === "str" ? value.id : textBy(STR, body, value, at);
export const reprOf = (body: PythonBody, value: PythonValue, at: Node): IrValueId => textBy(REPR, body, value, at);

/** `methods`: those that can give an instance its text, the first choice first. */
function textBy(methods: readonly string[], body: PythonBody, value: PythonValue, at: Node): IrValueId {
  const { type } = value;
  if (isInstance(type)) return instanceText(body, { ...value, type }, textMethod(type, methods, at), at);
  const inner = (inside: PythonValue): IrValueId =>
    inside.type === "str" && methods === STR ? inside.id : textBy(methods, body, inside, at);
  if (hasAnyOutside(body, value)) return askAny(body, methods === STR ? "_text" : "_repr", [value], at).id;
  if (isOptionalValue(value)) return mapped(body, value, "str", inner, () => body.builder.emitStringConst("None")).id;
  if (isUnionValue(value)) return eachArm(body, value, "str", inner).id;
  if (isTupleValue(value)) return tupleText(body, value, at);
  if (isDictValue(value)) return askDict(body, "_text", [value], at).id;
  if (isSetValue(value)) return askSet(body, "_text", [value], at).id;
  if (isView(type)) return refuse(`the text of a ${type} is not supported`, at);
  if (isIterator(type)) return refuse("the text of an iterator is its address, no text to rely on", at);
  if (isLambda(type)) return refuse("the text of a function is its address, no text to rely on", at);
  if (!isList(type)) return SCALAR_TEXTS[type as ScalarType](body, value);
  requireText(body, type.element, at);
  return body.callListPrelude("_list_text", { ...value, type }).id;
}

function tupleText(body: PythonBody, value: TupleValue, at: Node): IrValueId {
  const { builder } = body;
  const element = elementsOf(body, value);
  const { length } = value.type.elements;
  const texts = value.type.elements.flatMap((_, index) => {
    const start = builder.emitStringConst(index ? ", " : "(");
    return [start, reprOf(body, element(index), at)];
  });
  return joined(body, [...texts, builder.emitStringConst(length === 1 ? ",)" : ")")]).id;
}

const SCALAR_TEXTS: Readonly<Record<ScalarType, (body: PythonBody, value: PythonValue) => IrValueId>> = {
  str: (body, value) => body.callPrelude("_str_repr", value).id,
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
function requireText(body: PythonBody, type: ValueType, at: Node): void {
  if (isInstance(type)) body.useOfCallee(textMethod(type, REPR, at), at);
  else for (const each of partsOf(type)) requireText(body, each, at);
}

/** The types of the elements. Those of an `Any` never have code of the program. */
const partsOf = (type: ValueType): readonly ValueType[] =>
  isAny(type)
    ? []
    : isList(type) || isOptional(type) || isSet(type)
      ? [type.element]
      : isTuple(type)
        ? type.elements
        : isUnion(type)
          ? type.arms
          : isDict(type)
            ? [type.keyType, type.value]
            : [];

/** Whether code of the program gives values of this type their text. */
export const hasOwnText = (type: ValueType): boolean => isInstance(type) || partsOf(type).some(hasOwnText);
