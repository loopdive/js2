// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's strings and lists: their length, their elements, and the text of every value. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { irIntrinsicFuncRef } from "../../ir/core/callable-bindings.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import { irVecElemSetSymbol } from "../../ir/vector-runtime.js";
import { askAny, hasAny, runAny } from "./any.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { textConstant, truthConstant } from "./constants.js";
import { askDict, isDict, isDictValue, isView, keyFor, setItem, sizeOf } from "./dictionaries.js";
import { refuse } from "./diagnostics.js";
import { isListValue, itemAt, setItemAt } from "./lists.js";
import { isInstanceValue, isNotNone } from "./instances.js";
import { isIterator } from "./iterators.js";
import { floatConstant, intConstant, MAX_INT, rangeOf } from "./numbers.js";
import { isOptionalValue, mapped } from "./optionals.js";
import { adapted, eachArm, isAny, isUnionValue } from "./unions.js";
import { partOfText } from "./runtime-calls.js";
import type { Node } from "./syntax.js";
import { elementsOf, isTuple, isTupleValue, type TupleValue } from "./tuples.js";
import { elementStorage, F64, I32, isList, type ListType, type ValueType } from "./types.js";

const i32 = (body: PythonBody, value: number): IrValueId => body.builder.emitConst({ kind: "i32", value }, I32);

/** The length as an `i32`; undefined for a value that has none. */
function length(body: PythonBody, value: PythonValue): IrValueId | undefined {
  if (isListValue(value)) return body.builder.emitVecLenI32(value.id);
  if (isTuple(value.type)) return i32(body, value.type.elements.length);
  const { type, id } = value;
  if (isDict(type) || isView(type)) return sizeOf(body, { type: isView(type) ? type.of : type, id });
  if (type !== "str") return undefined;
  return body.builder.emitUnary("i32.trunc_sat_f64_s", body.builder.emitStringLen(value.id), I32);
}

export function lengthOf(body: PythonBody, value: PythonValue, at: Node): PythonValue {
  if (hasAny(value)) return askAny(body, "_length", [value], at);
  const id = length(body, value) ?? refuse(`a value of type ${value.type} has no length`, at);
  return {
    type: "int",
    id: body.builder.emitUnary("f64.convert_i32_s", id, F64),
    range: { min: 0, max: 2 ** 31 - 1 },
  };
}

/** The place `index` stands for, counted from the end if it is negative, after a check against the length. */
function position(body: PythonBody, of: PythonValue, given: PythonValue, failure: string, at: Node): IrValueId {
  const index = adapted(body, given, "int");
  if (index.type !== "int") refuse(`an index has to be an int, not ${index.type}`, at);
  const { builder } = body;
  const size = length(body, of) ?? refuse(`a value of type ${of.type} has no elements`, at);
  const number = builder.emitUnary("i32.trunc_sat_f64_s", index.id, I32);
  const place =
    rangeOf(index).min >= 0
      ? number
      : builder.emitIfElseValue(
          builder.emitBinary("i32.lt_s", number, i32(body, 0), irBool()),
          () => builder.emitBinary("i32.add", number, size, I32),
          () => number,
          I32,
        );
  // Without a sign, so that this covers a negative place too.
  body.failIf(builder.emitBinary("i32.ge_u", place, size, irBool()), failure);
  return place;
}

/** The element at a `place` that exists. */
export function elementAt(body: PythonBody, of: PythonValue, place: IrValueId): PythonValue {
  const { builder } = body;
  if (isListValue(of)) return itemAt(body, of, place);
  return {
    type: "str",
    id: partOfText(body, of.id, place, builder.emitBinary("i32.add", place, i32(body, 1), I32)),
  };
}

/** The type of an index of a value of `type`; undefined if any type can be tried. */
export const indexType = (type: ValueType): ValueType | undefined => (isDict(type) ? type.keyType : undefined);

export function indexed(body: PythonBody, of: PythonValue, index: PythonValue, at: Node): PythonValue {
  if (hasAny(of)) return askAny(body, "_item", [of, index], at);
  if (isDictValue(of)) return askDict(body, "_get", [of, keyFor(body, of, index, at)], at);
  if (isTupleValue(of)) return tupleElement(body, of, index, at);
  return elementAt(body, of, position(body, of, index, `_${isList(of.type) ? "list" : "string"}_index_error`, at));
}

function tupleElement(body: PythonBody, tuple: TupleValue, index: PythonValue, at: Node): PythonValue {
  const { length } = tuple.type.elements;
  const { min, max } = rangeOf(index);
  if (index.type !== "int" || min !== max || min < -length || min >= length)
    refuse(`the index of a ${tuple.type} has to be a constant from ${-length} to ${length - 1}`, at);
  return elementsOf(body, tuple)(min < 0 ? min + length : min);
}

/** The values of `count` targets that `value` is assigned to. */
export function unpacked(body: PythonBody, given: PythonValue, count: number, at: Node): readonly PythonValue[] {
  const value = hasAny(given) ? askAny(body, "_listed", [given], at) : given;
  const places = Array.from({ length: count }, (_, index) => index);
  if (isTupleValue(value)) {
    const { length } = value.type.elements;
    if (length !== count) refuse(`${count} targets cannot take the ${length} values of a ${value.type}`, at);
    return places.map(elementsOf(body, value));
  }
  if (!isListValue(value) && value.type !== "str") refuse(`a value of type ${value.type} has no elements`, at);
  const size = lengthOf(body, value, at);
  body.runPrelude("_require_count", size, intConstant(body, count));
  return places.map((place) => elementAt(body, value, i32(body, place)));
}

/** The part of `of` from `start` to `stop`; without them, from its start or to its end. */
export function sliced(
  body: PythonBody,
  of: PythonValue,
  bounds: readonly (PythonValue | undefined)[],
  at: Node,
): PythonValue {
  const [start = intConstant(body, 0), given] = bounds.map((bound) => bound && adapted(body, bound, "int"));
  if (hasAny(of)) return askAny(body, "_part", [of, start, given ?? intConstant(body, MAX_INT)], at);
  if (!isListValue(of) && of.type !== "str") refuse(`a slice of ${of.type} is not supported`, at);
  const stop = given ?? lengthOf(body, of, at);
  for (const { type } of [start, stop]) if (type !== "int") refuse(`an index has to be an int, not ${type}`, at);
  return isListValue(of)
    ? body.callListPrelude("_slice", of, start, stop)
    : body.callPrelude("_text_slice", of, start, stop);
}

export function storeElement(
  body: PythonBody,
  of: PythonValue,
  index: PythonValue,
  given: PythonValue,
  at: Node,
): void {
  if (isAny(of.type)) {
    const value = adapted(body, given, body.module.any);
    if (!isAny(value.type)) refuse(`an Any cannot hold a value of type ${given.type}`, at);
    runAny(body, "_set_item", [of, index, value], at);
    return;
  }
  if (isDictValue(of)) {
    setItem(body, of, index, given, at);
    return;
  }
  const list = isListValue(of) ? of : refuse(`a value of type ${of.type} has no elements to assign`, at);
  const { element } = list.type;
  const value = adapted(body, given, element);
  if (element !== value.type) refuse(`a ${of.type} cannot hold a value of type ${value.type}`, at);
  const place = position(body, of, index, "_list_assignment_error", at);
  setItemAt(body, list, place, value);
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
  append: (body, list, [given, ...more], at) => {
    const { element } = list.type;
    const value = given && adapted(body, given, element);
    if (!value || more.length || value.type !== element)
      return refuse(`append to a ${list.type} takes one ${element}`, at);
    const storage = elementStorage(element);
    const stored = body.intoStorage(value, storage);
    body.builder.emitCall(
      irIntrinsicFuncRef(irVecElemSetSymbol(storage)),
      [list.id, length(body, list)!, stored],
      null,
    );
    return undefined;
  },
  insert: (body, list, args, at) => {
    const { element } = list.type;
    const [place, given, ...more] = args;
    const value = given && adapted(body, given, element);
    if (more.length || place?.type !== "int" || value?.type !== element)
      return refuse(`insert into a ${list.type} takes a place and one ${element}`, at);
    return body.call(body.prelude.function("_insert", element)!, [list, place, value], at);
  },
  reverse: (body, list, args, at) => {
    if (args.length) refuse("reverse() takes no arguments", at);
    return body.call(body.prelude.function("_reverse", list.type.element)!, [list], at);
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

export function joined(body: PythonBody, texts: readonly IrValueId[]): PythonValue {
  const { builder } = body;
  const [first, ...rest] = texts;
  if (first === undefined) return textConstant(body, "");
  return {
    type: "str",
    id: rest.reduce((text, next) => builder.emitStringConcat(text, next), first),
  };
}

export function truth(body: PythonBody, value: PythonValue): IrValueId {
  if (value.type === "bool") return value.id;
  const { builder } = body;
  if (isInstanceValue(value)) return isNotNone(body, value);
  if (isOptionalValue(value)) {
    const no = (): IrValueId => truthConstant(body, false).id;
    return mapped(body, value, "bool", (inside) => truth(body, inside), no).id;
  }
  if (isUnionValue(value)) return eachArm(body, value, "bool", (inside) => truth(body, inside)).id;
  if (isIterator(value.type)) return truthConstant(body, true).id;
  const size = length(body, value);
  return size === undefined
    ? builder.emitBinary("f64.ne", value.id, floatConstant(body, 0), irBool())
    : builder.emitBinary("i32.gt_s", size, i32(body, 0), irBool());
}
