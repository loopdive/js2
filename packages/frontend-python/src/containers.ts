// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's strings and lists: their length, their elements, and the text of every value. */
import { plain, plainOrNone } from "./mixed-members.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { irIntrinsicFuncRef } from "@loopdive/js2-core/ir/core/callable-bindings.js";
import { irBool } from "@loopdive/js2-core/ir/numeric/boolean-brand.js";
import { irVecElemSetSymbol } from "@loopdive/js2-core/ir/vector-runtime.js";
import { askAny, hasAny, runAny } from "./any.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { elementFor, isCollection, placeIn } from "./collection-type.js";
import { textConstant, truthConstant } from "./constants.js";
import { isDict, isDictValue, isView, itemOf, setItem, sizeOf } from "./dictionaries.js";
import { askDeque, isDequeValue, runDeque } from "./deques.js";
import { refuse } from "./diagnostics.js";
import { isListValue, itemAt, setItemAt } from "./lists.js";
import { isInstanceValue, isNotNone } from "./instances.js";
import { isIterator } from "./iterators.js";
import { isLambda } from "./lambda-type.js";
import { elementsIn, isLongTupleValue, readable, tupleFrom } from "./long-tuples.js";
import { floatConstant, intConstant, MAX_INT, rangeOf, constantInteger } from "./numbers.js";
import { required } from "./operands.js";
import { clampedInteger } from "./objects/integers.js";
import { isOptionalValue, mapped, withoutNothing } from "./optionals.js";
import { LISTS_MODULE } from "./library.js";
import { asLongTuple } from "./tuple-operations.js";
import { adapted, eachArm, heldBy, isAny, isUnionValue } from "./unions.js";
import { truth as truthOfObject, unpacked as partsOfObject } from "./objects/operations.js";
import { i32 } from "./objects/runtime.js";
import { partOfText } from "./runtime-calls.js";
import type { Node } from "./syntax.js";
import { elementsOf, isTuple, isTupleValue, type TupleValue, newTuple } from "./tuples.js";
import { elementStorage, F64, I32, OBJECT, type ValueType } from "./types.js";

/** The length as an `i32`; undefined for a value that has none. */
function length(body: PythonBody, value: PythonValue): IrValueId | undefined {
  if (isListValue(value) || isLongTupleValue(value)) return body.builder.emitVecLenI32(value.id);
  if (isTuple(value.type)) return i32(body, value.type.elements.length);
  const { type, id } = value;
  if (isDict(type) || isView(type) || isCollection(type)) return sizeOf(body, isView(type) ? type.of : type, id);
  if (type !== "str") return undefined;
  return body.builder.emitUnary("i32.trunc_sat_f64_s", body.builder.emitStringLen(value.id), I32);
}

export function lengthOf(body: PythonBody, given: PythonValue, at: Node): PythonValue {
  const value = required(body, given, "_none_has_no_length");
  if (hasAny(value)) return askAny(body, "_length", [value], at);
  if (isTuple(value.type)) return intConstant(body, value.type.elements.length);
  const id = length(body, value) ?? refuse(`a value of type ${value.type} has no length`, at);
  return {
    type: "int",
    id: body.builder.emitUnary("f64.convert_i32_s", id, F64),
    range: { min: 0, max: 2 ** 31 - 1 },
  };
}

/** The place `index` stands for, counted from the end if it is negative, after a check against the length. */
function position(body: PythonBody, of: PythonValue, given: PythonValue, failure: string, at: Node): IrValueId {
  const index = placeIn(body, given, at);
  const { builder } = body;
  const size = length(body, of)!;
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
  const list = readable(of);
  if (isListValue(list)) return itemAt(body, list, place);
  return {
    type: "str",
    id: partOfText(body, of.id, place, builder.emitBinary("i32.add", place, i32(body, 1), I32)),
  };
}

/** The type of an index of a value of `type`; undefined if any type can be tried. */
export const indexType = (type: ValueType): ValueType | undefined => {
  const of = withoutNothing(type);
  return isDict(of) ? of.keyType : undefined;
};

/** Whether an index of any number is good for `value`. */
const hasPlaces = (value: PythonValue): boolean =>
  isListValue(value) || isLongTupleValue(value) || value.type === "str";

export function indexed(body: PythonBody, container: PythonValue, given: PythonValue, at: Node): PythonValue {
  const of = required(body, container, "_none_not_subscriptable");
  if (hasAny(of)) return askAny(body, "_item", [of, given], at);
  if (isDictValue(of)) return itemOf(body, of, given, at);
  const index = plain(body, given);
  if (isTupleValue(of)) return tupleElement(body, of, index, at);
  if (isDequeValue(of)) return askDeque(body, "_item", [of, placeIn(body, index, at)], at);
  if (!hasPlaces(of)) refuse(`a value of type ${of.type} has no elements`, at);
  const kind = isLongTupleValue(of) ? "tuple" : isListValue(of) ? "list" : "string";
  return elementAt(body, of, position(body, of, index, `_${kind}_index_error`, at));
}

function tupleElement(body: PythonBody, tuple: TupleValue, index: PythonValue, at: Node): PythonValue {
  const { length } = tuple.type.elements;
  const { min, max } = rangeOf(index);
  if (index.type === "int" && min !== max) return indexed(body, asLongTuple(body, tuple, at)!, index, at);
  if (index.type !== "int" || min < -length || min >= length)
    refuse(`the index of a ${tuple.type} has to be a constant from ${-length} to ${length - 1}`, at);
  return elementsOf(body, tuple)(min < 0 ? min + length : min);
}

/** The values of `count` targets that `value` is assigned to. */
export function unpacked(body: PythonBody, given: PythonValue, count: number, at: Node): readonly PythonValue[] {
  if (given.type === OBJECT) return partsOfObject(body, given, count, at);
  const present = required(body, given, "_none_not_unpacked");
  const isOfDeque = isDequeValue(present);
  const ask = hasAny(present) ? askAny : isOfDeque ? askDeque : undefined;
  const value = ask?.(body, "_listed", [present], at) ?? present;
  const places = Array.from({ length: count }, (_, index) => index);
  if (isTupleValue(value)) {
    const { length } = value.type.elements;
    if (length !== count) refuse(`${count} targets cannot take the ${length} values of a ${value.type}`, at);
    return places.map(elementsOf(body, value));
  }
  if (!hasPlaces(value)) refuse(`a value of type ${value.type} has no elements`, at);
  const size = lengthOf(body, value, at);
  // Only of a list does Python's message say how long it is.
  body.runPrelude(
    isListValue(value) && !isOfDeque ? "_require_count" : "_require_length",
    size,
    intConstant(body, count),
  );
  return places.map((place) => elementAt(body, value, i32(body, place)));
}

/** `value` as a bound of a slice, which can lie anywhere behind the end. */
export function sliceBound(body: PythonBody, value: PythonValue, at: Node): PythonValue {
  const bound = clampedInteger(body, adapted(body, plain(body, value), "int"), at);
  return bound.type === "int" ? bound : refuse(`an index has to be an int, not ${bound.type}`, at);
}

/** The part of `tuple` between two bounds that the compiler knows; undefined if it does not or the part is empty. */
function knownPart(
  body: PythonBody,
  tuple: TupleValue,
  start: PythonValue | undefined,
  stop: PythonValue | undefined,
): PythonValue | undefined {
  const [first, last] = [start && constantInteger(start), stop && constantInteger(stop)];
  if ((start && first === undefined) || (stop && last === undefined)) return undefined;
  const places = [...tuple.type.elements.keys()].slice(first, last);
  return places.length ? newTuple(body, places.map(elementsOf(body, tuple))) : undefined;
}

/** The part of `of` from the first of the `given` bounds to the second one, by the step that the third one says. */
export function sliced(
  body: PythonBody,
  given: PythonValue,
  bounds: readonly (PythonValue | undefined)[],
  at: Node,
): PythonValue {
  const [start, stop, step] = bounds.map((bound) => bound && sliceBound(body, bound, at));
  const first = start ?? intConstant(body, 0);
  const of = required(body, given, "_none_not_subscriptable");
  if (hasAny(of)) {
    if (step) refuse("a slice of an Any with a step is not supported", at);
    return askAny(body, "_part", [of, first, stop ?? intConstant(body, MAX_INT)], at);
  }
  const part = isTupleValue(of) && !step && knownPart(body, of, start, stop);
  if (part) return part;
  const tuple = asLongTuple(body, of, at);
  if (tuple) return tupleFrom(sliced(body, elementsIn(tuple), bounds, at) as ListValue);
  if (!isListValue(of) && of.type !== "str") refuse(`a slice of ${of.type} is not supported`, at);
  if (step) {
    const args = [start, stop].map((bound) => bound ?? ({ kind: "none" } as const));
    return body.callLibrary(LISTS_MODULE, "_stepped", [of, ...args, step], at)!;
  }
  const last = stop ?? lengthOf(body, of, at);
  return isListValue(of)
    ? body.callListPrelude("_slice", of, first, last)
    : body.callPrelude("_text_slice", of, first, last);
}

export function storeElement(
  body: PythonBody,
  container: PythonValue,
  index: PythonValue,
  given: PythonValue,
  at: Node,
): void {
  const of = required(body, container, "_none_takes_no_items");
  if (of.type === OBJECT) {
    runAny(body, "_set_item", [of, index, given], at);
    return;
  }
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
  if (isDequeValue(of)) {
    runDeque(body, "_set_item", [of, placeIn(body, index, at), elementFor(body, of, given, at)], at);
    return;
  }
  const list = isListValue(of) ? of : refuse(`a value of type ${of.type} has no elements to assign`, at);
  const { element } = list.type;
  const value = heldBy(body, list.type, 0, given);
  if (element !== value.type) refuse(`a ${of.type} cannot hold a value of type ${value.type}`, at);
  const place = position(body, of, index, "_list_assignment_error", at);
  setItemAt(body, list, place, value);
}

/** The loop condition and the element of `for element in of`, which sees what the body appends. */
export const withinLength = (body: PythonBody, of: PythonValue, place: IrValueId): IrValueId =>
  body.builder.emitBinary("i32.lt_s", place, length(body, of)!, irBool());

/** `list.append(given)` */
export function append(body: PythonBody, list: ListValue, given: PythonValue, at: Node): void {
  const { element } = list.type;
  const value = heldBy(body, list.type, 0, given);
  if (value.type !== element) refuse(`append to a ${list.type} takes one ${element}`, at);
  const storage = elementStorage(element);
  const size = body.builder.emitVecLenI32(list.id);
  const stored = body.intoStorage(value, storage);
  body.builder.emitCall(irIntrinsicFuncRef(irVecElemSetSymbol(storage)), [list.id, size, stored], null);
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

export function truth(body: PythonBody, given: PythonValue): IrValueId {
  const value = plainOrNone(body, given);
  if (value.type === "bool") return value.id;
  if (value.type === OBJECT) return truthOfObject(body, value);
  // The NaN of a long integer is not 0 either.
  const { builder } = body;
  if (isInstanceValue(value)) return isNotNone(body, value);
  if (isOptionalValue(value)) {
    const no = (): IrValueId => truthConstant(body, false).id;
    return mapped(body, value, "bool", (inside) => truth(body, inside), no).id;
  }
  if (isUnionValue(value)) return eachArm(body, value, "bool", (inside) => truth(body, inside)).id;
  if (isIterator(value.type) || isLambda(value.type)) return truthConstant(body, true).id;
  const size = length(body, value);
  return size === undefined
    ? builder.emitBinary("f64.ne", value.id, floatConstant(body, 0), irBool())
    : builder.emitBinary("i32.gt_s", size, i32(body, 0), irBool());
}
