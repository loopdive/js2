// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's strings and lists: their length, their elements, and the text of every value. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { IN_BOUNDS } from "../../ir/core/nodes.js";
import { irIntrinsicFuncRef } from "../../ir/core/callable-bindings.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import { irVecElemSetSymbol } from "../../ir/vector-runtime.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { refuse } from "./diagnostics.js";
import { instanceText, isInstanceValue, isNotNone } from "./instances.js";
import { floatConstant, rangeOf } from "./numbers.js";
import { numberText, partOfText } from "./runtime-calls.js";
import type { Node } from "./syntax.js";
import { sharedStorage, F64, I32, isList, type ListType, type ScalarType, STRING } from "./types.js";

const isListValue = (value: PythonValue): value is ListValue => isList(value.type);

const i32 = (body: PythonBody, value: number): IrValueId => body.builder.emitConst({ kind: "i32", value }, I32);

export function newList(body: PythonBody, type: ListType, values: readonly PythonValue[]): PythonValue {
  const storage = sharedStorage(type.element);
  const ids = values.map((value) => body.intoStorage(value, storage));
  return { type, id: body.builder.emitVecNewFixed(ids, storage, type.irType) };
}

/** The length as an `i32`; undefined for a value that has none. */
function length(body: PythonBody, value: PythonValue): IrValueId | undefined {
  if (isListValue(value)) return body.builder.emitVecLenI32(value.id);
  if (value.type !== "str") return undefined;
  return body.builder.emitUnary("i32.trunc_sat_f64_s", body.builder.emitStringLen(value.id), I32);
}

export function lengthOf(body: PythonBody, value: PythonValue, at: Node): PythonValue {
  const id = length(body, value) ?? refuse(`a value of type ${value.type} has no length`, at);
  return {
    type: "int",
    id: body.builder.emitUnary("f64.convert_i32_s", id, F64),
    range: { min: 0, max: 2 ** 31 - 1 },
  };
}

/** The place `index` stands for, counted from the end if it is negative, after a check against the length. */
function position(body: PythonBody, of: PythonValue, index: PythonValue, failure: string, at: Node): IrValueId {
  if (index.type !== "int") refuse(`an index has to be an int, not ${index.type}`, at);
  const { builder } = body;
  const size = length(body, of) ?? refuse(`a value of type ${of.type} has no elements`, at);
  const given = builder.emitUnary("i32.trunc_sat_f64_s", index.id, I32);
  const place =
    rangeOf(index).min >= 0
      ? given
      : builder.emitIfElseValue(
          builder.emitBinary("i32.lt_s", given, i32(body, 0), irBool()),
          () => builder.emitBinary("i32.add", given, size, I32),
          () => given,
          I32,
        );
  // Without a sign, so that this covers a negative place too.
  body.failIf(builder.emitBinary("i32.ge_u", place, size, irBool()), failure);
  return place;
}

/** The element at a `place` that exists. */
export function elementAt(body: PythonBody, of: PythonValue, place: IrValueId): PythonValue {
  const { builder } = body;
  if (isListValue(of)) {
    const { element } = of.type;
    return body.fromStorage(element, builder.emitVecGet(of.id, place, sharedStorage(element), IN_BOUNDS));
  }
  return {
    type: "str",
    id: partOfText(body, of.id, place, builder.emitBinary("i32.add", place, i32(body, 1), I32)),
  };
}

export function indexed(body: PythonBody, of: PythonValue, index: PythonValue, at: Node): PythonValue {
  return elementAt(body, of, position(body, of, index, `_${isList(of.type) ? "list" : "string"}_index_error`, at));
}

export function storeElement(
  body: PythonBody,
  of: PythonValue,
  index: PythonValue,
  value: PythonValue,
  at: Node,
): void {
  if (!isList(of.type)) refuse(`a value of type ${of.type} has no elements to assign`, at);
  const { element } = of.type;
  if (element !== value.type) refuse(`a ${of.type} cannot hold a value of type ${value.type}`, at);
  const place = position(body, of, index, "_list_assignment_error", at);
  body.builder.emitVecSet(of.id, place, body.intoStorage(value, sharedStorage(element)), IN_BOUNDS);
}

/** The loop condition and the element of `for element in of`, which sees what the body appends. */
export const withinLength = (body: PythonBody, of: PythonValue, place: IrValueId): IrValueId =>
  body.builder.emitBinary("i32.lt_s", place, length(body, of)!, irBool());

type ListMethod = (
  body: PythonBody,
  list: ListValue,
  args: readonly PythonValue[],
  at: Node,
) => PythonValue | undefined;

const LIST_METHODS: Readonly<Record<string, ListMethod>> = {
  append: (body, list, [value, ...more], at) => {
    const { element } = list.type;
    if (!value || more.length || value.type !== element)
      return refuse(`append to a ${list.type} takes one ${element}`, at);
    const storage = sharedStorage(element);
    const stored = body.intoStorage(value, storage);
    body.builder.emitCall(
      irIntrinsicFuncRef(irVecElemSetSymbol(storage)),
      [list.id, length(body, list)!, stored],
      null,
    );
    return undefined;
  },
  pop: (body, list, args, at) => {
    if (args.length) refuse("pop with an index is not supported", at);
    const { builder } = body;
    const size = length(body, list)!;
    body.failIf(builder.emitUnary("i32.eqz", size, irBool()), "_empty_pop");
    const last = builder.emitBinary("i32.sub", size, i32(body, 1), I32);
    const element = elementAt(body, list, last);
    builder.emitVecSetLength(list.id, last);
    return element;
  },
};

export function callListMethod(
  body: PythonBody,
  object: PythonValue,
  name: string,
  args: readonly PythonValue[],
  at: Node,
): PythonValue | undefined {
  if (!isListValue(object) || !Object.hasOwn(LIST_METHODS, name))
    return refuse(`the method '${name}' of ${object.type} is not supported`, at);
  return LIST_METHODS[name]!(body, object, args, at);
}

/** What `str(value)` returns. */
export function textOf(body: PythonBody, value: PythonValue, at: Node): IrValueId {
  if (value.type === "str") return value.id;
  return isInstanceValue(value) ? instanceText(body, value, ["__str__", "__repr__"], at) : reprOf(body, value, at);
}

/** What `repr(value)` returns. */
export function reprOf(body: PythonBody, value: PythonValue, at: Node): IrValueId {
  const { builder } = body;
  if (isInstanceValue(value)) return instanceText(body, value, ["__repr__"], at);
  if (isListValue(value)) {
    checkElementText(value.type, at);
    return body.callListPrelude("_list_text", value).id;
  }
  switch (value.type as ScalarType) {
    case "str":
      return refuse(NO_TEXT_REPR, at);
    case "int": {
      const { min, max } = rangeOf(value);
      return min === max ? builder.emitStringConst(String(min)) : numberText(body, value.id);
    }
    case "bool":
      return builder.emitIfElseValue(
        value.id,
        () => builder.emitStringConst("True"),
        () => builder.emitStringConst("False"),
        STRING,
      );
    case "float":
      return body.callPrelude("_float_text", value).id;
  }
}

const NO_TEXT_REPR = "the text of a str inside of a list, with its quotes, is not supported";

/** The prelude asks for the text of each element, at no place in the program: refuse here what it cannot get. */
function checkElementText({ element }: ListType, at: Node): void {
  if (isList(element)) checkElementText(element, at);
  else if (element === "str") refuse(NO_TEXT_REPR, at);
  else if (isInstance(element) && !element.method("__repr__")) refuse(`${element} has no __repr__`, at);
}

export function joined(body: PythonBody, texts: readonly IrValueId[]): PythonValue {
  const { builder } = body;
  const [first, ...rest] = texts;
  if (first === undefined) return { type: "str", id: builder.emitStringConst("") };
  return {
    type: "str",
    id: rest.reduce((text, next) => builder.emitStringConcat(text, next), first),
  };
}

export function truth(body: PythonBody, value: PythonValue): IrValueId {
  if (value.type === "bool") return value.id;
  const { builder } = body;
  if (isInstanceValue(value)) return isNotNone(body, value);
  const size = length(body, value);
  return size === undefined
    ? builder.emitBinary("f64.ne", value.id, floatConstant(body, 0), irBool())
    : builder.emitBinary("i32.gt_s", size, i32(body, 0), irBool());
}
