// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Comparisons of values of any type. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { askAny, hasAny, hasAnyOutside, isObject } from "./any.js";
import { ORDERS } from "./any-code.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { type InstanceType, isInstance } from "./classes.js";
import { textConstant, truthConstant } from "./constants.js";
import { ITERABLES_MODULE } from "./library.js";
import { isListValue } from "./lists.js";
import { refuse } from "./diagnostics.js";
import { type InstanceValue, isInstanceValue, isPresent, isSame, present } from "./instances.js";
import type { PythonFunction } from "./module.js";
import { textsOrdered } from "./numbers.js";
import { raiseForOperator, required, requiredForOperator } from "./operands.js";
import { isMissing, isOptional, isOptionalValue, mapped, type OptionalValue } from "./optionals.js";
import { eachArm, heldBy, isUnion, isUnionValue, type UnionValue } from "./unions.js";
import { askDict, isDict, isDictValue } from "./dictionaries.js";
import { askSet, isSet, isSetValue, type SetValue } from "./sets.js";
import { callSpecial } from "./special-methods.js";
import type { ComparisonOperator, Expression, Node, OrderComparison } from "./syntax.js";
import { boxed, requireIdentity } from "./objects/conversions.js";
import { isNumber } from "./objects/integer-values.js";
import { comparedExactly } from "./objects/integers.js";
import { comparison as comparisonOfObjects } from "./objects/operations.js";
import { elementsOf, isTupleValue, type TupleValue } from "./tuples.js";
import { nameOf } from "./type-names.js";
import { irTypeOf, isInt, isList, isNumeric, OBJECT, type ValueType } from "./types.js";
import { asLongTuple, elementsIn, isLongTupleValue, readable } from "./long-tuples.js";

export function comparison(
  body: PythonBody,
  operator: ComparisonOperator,
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): PythonValue {
  const id = compare(body, operator, left, right, at);
  return { type: "bool", id };
}

function compare(
  body: PythonBody,
  operator: ComparisonOperator,
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): IrValueId {
  switch (operator) {
    case "in":
    case "not in":
      return unless(body, operator === "not in", contains(body, right, left, at));
    case "is":
    case "is not":
      if (isObject(left) || isObject(right)) {
        requireIdentity([left, right], at);
        return comparisonOfObjects(body, operator, boxed(body, left, at), boxed(body, right, at)).id;
      }
      if ((isList(left.type) || isDict(left.type)) && left.type === right.type)
        return unless(
          body,
          operator === "is not",
          body.builder.emitBinary("ref.eq", left.id, right.id, irTypeOf("bool")),
        );
      if (!isInstanceValue(left) || left.type !== right.type) return refused(operator, left, right, at);
      return unless(body, operator === "is not", isSame(body, left, { ...right, type: left.type }));
    case "==":
    case "!=":
      return equal(body, operator, left, right, at);
    default:
      return inOrder(body, operator, left, right, at);
  }
}

const refused = (operator: ComparisonOperator, left: PythonValue, right: PythonValue, at: Expression): never =>
  refuse(`'${operator}' between ${left.type} and ${right.type} is not supported`, at);

const unless = ({ builder }: PythonBody, negated: boolean, id: IrValueId): IrValueId =>
  negated ? builder.emitUnary("i32.eqz", id, irTypeOf("bool")) : id;

function equal(
  body: PythonBody,
  operator: "==" | "!=",
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): IrValueId {
  if (isNumber(left) && isNumber(right)) return comparedExactly(body, operator, left, right, at);
  const isNegated = operator === "!=";
  if (hasAnyOutside(body, left, right)) return unless(body, isNegated, askAny(body, "_same", [left, right], at).id);
  if (left.type === "str" && right.type === "str") return body.builder.emitStringEq(left.id, right.id, isNegated);
  // Without __eq__, two instances are equal if they are the same.
  if (isInstanceValue(left) && left.type === right.type)
    return unless(body, isNegated, isSame(body, left, { ...right, type: left.type }));
  if (isTupleValue(left) && isTupleValue(right)) return unless(body, isNegated, equalTuples(body, left, right, at));
  const lists = listsOfTuples(body, left, right);
  if (lists) return equal(body, operator, ...lists, at);
  if (isListValue(left) && left.type === right.type)
    return unless(body, isNegated, body.callListPrelude("_equal_lists", left, right).id);
  if (isListValue(left) && isListValue(right))
    return unless(body, isNegated, body.callLibrary(ITERABLES_MODULE, "_have_same", [left, right], at)!.id);
  if (isDictValue(left) && isDictValue(right))
    return unless(body, isNegated, askDict(body, "_equal", [left, right], at).id);
  if (isSetValue(left) && isSetValue(right))
    return unless(body, isNegated, askSet(body, "_equal", [left, right], at).id);
  if (isOptionalValue(left)) return unless(body, isNegated, equalOptional(body, left, right, at));
  if (isUnionValue(left)) return unless(body, isNegated, equalUnion(body, left, right, at));
  if (isUnionValue(right)) return unless(body, isNegated, equalUnion(body, right, left, at));
  if (isOptionalValue(right)) return unless(body, isNegated, equalOptional(body, right, left, at));
  if (areUnlike(left.type, right.type)) return truthConstant(body, isNegated).id;
  return refused(operator, left, right, at);
}

function inOrder(
  body: PythonBody,
  operator: OrderComparison,
  first: PythonValue,
  second: PythonValue,
  at: Expression,
): IrValueId {
  if (hasAny(first, second)) return askAny(body, ORDERS[operator], [first, second], at).id;
  const [left, right] = requiredForOperator(body, "_no_order", operator, [first, second], at);
  if (isNumber(left) && isNumber(right)) return comparedExactly(body, operator, left, right, at);
  if (left.type === "str" && right.type === "str") return textsOrdered(body, operator, left, right);
  if (isTupleValue(left) && isTupleValue(right)) return orderedTuples(body, operator, left, right, at);
  const lists = listsOfTuples(body, left, right);
  if (lists) return inOrder(body, operator, ...lists, at);
  if (isSetValue(left) && isSetValue(right)) {
    const [less, more] = operator[0] === "<" ? [left, right] : [right, left];
    return askSet(body, operator.length === 1 ? "_less" : "_at_most", [less, more], at).id;
  }
  if (isListValue(left) && isListValue(right)) {
    const [less, more] = operator[0] === "<" ? [left, right] : [right, left];
    const orSame = truthConstant(body, operator.length === 2);
    return body.callLibrary(ITERABLES_MODULE, "_is_before", [less, more, orSame], at)!.id;
  }
  if (isInstanceValue(left) && left.type === right.type)
    return ordered(body, operator, left, { ...right, type: left.type }, at) ?? refused(operator, left, right, at);
  return refused(operator, left, right, at);
}

/** The elements of two tuples, at least one of which is `tuple[X, ...]`; undefined for other values. */
function listsOfTuples(
  body: PythonBody,
  left: PythonValue,
  right: PythonValue,
): readonly [ListValue, ListValue] | undefined {
  if (!isLongTupleValue(left) && !isLongTupleValue(right)) return undefined;
  const [one, other] = [asLongTuple(body, left), asLongTuple(body, right)];
  return one && other && [elementsIn(one), elementsIn(other)];
}

function contains(body: PythonBody, of: PythonValue, given: PythonValue, at: Expression): IrValueId {
  const container = readable(required(body, of, "_none_contains_nothing"));
  const { type } = container;
  const canBeUnlike = isList(type) || isSet(type) || type === "str" || (isDict(type) && type.keyType === "str");
  if (hasAny(container) || (canBeUnlike && hasAny(given))) return askAny(body, "_contains", [container, given], at).id;
  if (isSetValue(container)) return setContains(body, container, given, at);
  const value = isDict(type) || isList(type) ? heldBy(body, type, 0, given) : given;
  if (isDictValue(container) && value.type === container.type.keyType)
    return askDict(body, "_contains", [container, value], at).id;
  if (isListValue(container) && value.type === container.type.element)
    return body.callListPrelude("_contains", container, value).id;
  if (container.type === "str" && value.type === "str") return body.callPrelude("_text_contains", container, value).id;
  if (isTupleValue(container)) {
    const element = elementsOf(body, container);
    return container.type.elements
      .map((_, index) => equalElements(body, value, element(index), at))
      .reduce((left, right) => body.builder.emitBinary("i32.or", left, right, irTypeOf("bool")));
  }
  return refuse(`'in' between ${value.type} and ${container.type} is not supported`, at);
}

/** A value of another type is no element. */
function setContains(body: PythonBody, set: SetValue, given: PythonValue, at: Expression): IrValueId {
  const inside = (value: PythonValue): IrValueId => askSet(body, "_contains", [set, value], at).id;
  if (isOptionalValue(given)) return mapped(body, given, "bool", inside, () => truthConstant(body, false).id).id;
  return inside(given);
}

function equalOptional(body: PythonBody, left: OptionalValue, right: PythonValue, at: Expression): IrValueId {
  const missing = (): IrValueId => (isOptionalValue(right) ? isMissing(body, right) : truthConstant(body, false).id);
  return mapped(body, left, "bool", (inside) => equalElements(body, inside, right, at), missing).id;
}

const equalUnion = (body: PythonBody, left: UnionValue, right: PythonValue, at: Expression): IrValueId =>
  eachArm(body, left, "bool", (inside) => equalElements(body, inside, right, at)).id;

function equalTuples(body: PythonBody, left: TupleValue, right: TupleValue, at: Expression): IrValueId {
  const { length } = left.type.elements;
  if (length !== right.type.elements.length) return truthConstant(body, false).id;
  const [ofLeft, ofRight] = [elementsOf(body, left), elementsOf(body, right)];
  const from = (index: number): IrValueId => {
    const same = equalElements(body, ofLeft(index), ofRight(index), at);
    return index + 1 === length
      ? same
      : body.choose(
          "bool",
          same,
          () => from(index + 1),
          () => same,
        ).id;
  };
  return from(0);
}

/** The first elements that are not equal decide; without any, the longer tuple is the greater one. */
function orderedTuples(
  body: PythonBody,
  operator: OrderComparison,
  left: TupleValue,
  right: TupleValue,
  at: Expression,
): IrValueId {
  const longer = left.type.elements.length - right.type.elements.length;
  const [ofLeft, ofRight] = [elementsOf(body, left), elementsOf(body, right)];
  const from = (index: number): IrValueId => {
    if (index === left.type.elements.length || index === right.type.elements.length)
      return truthConstant(body, longer ? longer < 0 === (operator[0] === "<") : operator.length === 2).id;
    const [one, other] = [ofLeft(index), ofRight(index)];
    const next = (): IrValueId => from(index + 1);
    const decide = (): IrValueId => orderedElements(body, operator, one, other, at);
    return body.choose("bool", equalElements(body, one, other, at), next, decide).id;
  };
  return from(0);
}

/** Values of two kinds are never equal. */
function equalElements(body: PythonBody, left: PythonValue, right: PythonValue, at: Expression): IrValueId {
  return areUnlike(left.type, right.type) ? truthConstant(body, false).id : equal(body, "==", left, right, at);
}

/** Only the run knows whether the program gets to elements that have no order. */
function orderedElements(
  body: PythonBody,
  operator: OrderComparison,
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): IrValueId {
  const hasNoOrder = isInstanceValue(left) && left.type === right.type && !orderOf(left.type, operator);
  if (!hasNoOrder && !areUnlike(left.type, right.type)) return inOrder(body, operator, left, right, at);
  raiseForOperator(body, "_no_order", operator, [left, right], at);
  return truthConstant(body, false).id;
}

/** Whether the values are surely of two kinds. Instances of two classes can both be None. */
function areUnlike(left: ValueType, right: ValueType): boolean {
  if (left === OBJECT || right === OBJECT || (isInstance(left) && isInstance(right))) return false;
  // Two of them can both be None, or of one type.
  if ([left, right].some((type) => isOptional(type) || isUnion(type))) return false;
  return kindOf(left) !== kindOf(right);
}

function kindOf(type: ValueType): string {
  if (isNumeric(type) || isInt(type)) return "number";
  return isInstance(type) ? "instance" : nameOf(type);
}

/** The method that can answer `operator` for two instances of `type`. */
const orderOf = (type: InstanceType, operator: OrderComparison): PythonFunction | undefined =>
  operator === "<" || operator === ">" ? type.special("__lt__") : undefined;

/** The order of two instances; undefined if their class has none. */
function ordered(
  body: PythonBody,
  operator: OrderComparison,
  left: InstanceValue,
  right: InstanceValue,
  at: Node,
): IrValueId | undefined {
  const method = orderOf(left.type, operator);
  if (!method) return undefined;
  // Without `__gt__`, Python asks the right one whether it is less.
  const [asked, other] = operator === "<" ? [left, right] : [right, left];
  if (!isPresent(body, asked))
    body.rarely(body.builder.emitRefIsNull(asked.id), () =>
      raiseForOperator(body, "_no_order", operator, [left, right], at),
    );
  return callSpecial(body, method, [present(body, asked), other], at).id;
}
