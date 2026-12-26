// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Comparisons of values of any type. */
import type { IrValueId } from "../../ir/core/nodes.js";
import type { PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { truthConstant } from "./constants.js";
import { isListValue } from "./lists.js";
import { refuse } from "./diagnostics.js";
import { isInstanceValue, isSame, nameOf, ordered, orderOf, raiseNoOrder } from "./instances.js";
import { compared, textsOrdered } from "./numbers.js";
import { isMissing, isOptional, isOptionalValue, mapped, type OptionalValue } from "./optionals.js";
import { adapted, eachArm, isUnion, isUnionValue, type UnionValue } from "./unions.js";
import { askDict, isDict, isDictValue } from "./dictionaries.js";
import type { ComparisonOperator, Expression, OrderComparison } from "./syntax.js";
import { elementsOf, isTupleValue, type TupleValue } from "./tuples.js";
import { irTypeOf, isList, isNumeric, type ValueType } from "./types.js";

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
      if (isList(left.type) && left.type === right.type)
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
  if (isNumeric(left.type) && isNumeric(right.type)) return compared(body, operator, left, right);
  const isNegated = operator === "!=";
  if (left.type === "str" && right.type === "str") return body.builder.emitStringEq(left.id, right.id, isNegated);
  // Without __eq__, two instances are equal if they are the same.
  if (isInstanceValue(left) && left.type === right.type)
    return unless(body, isNegated, isSame(body, left, { ...right, type: left.type }));
  if (isTupleValue(left) && isTupleValue(right)) return unless(body, isNegated, equalTuples(body, left, right, at));
  if (isListValue(left) && left.type === right.type)
    return unless(body, isNegated, body.callListPrelude("_equal_lists", left, right).id);
  if (isDictValue(left) && left.type === right.type)
    return unless(body, isNegated, askDict(body, "_equal", [left, right], at).id);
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
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): IrValueId {
  if (isNumeric(left.type) && isNumeric(right.type)) return compared(body, operator, left, right);
  if (left.type === "str" && right.type === "str") return textsOrdered(body, operator, left, right);
  if (isTupleValue(left) && isTupleValue(right)) return orderedTuples(body, operator, left, right, at);
  if (isInstanceValue(left) && left.type === right.type)
    return ordered(body, operator, left, { ...right, type: left.type }, at) ?? refused(operator, left, right, at);
  return refused(operator, left, right, at);
}

function contains(body: PythonBody, container: PythonValue, given: PythonValue, at: Expression): IrValueId {
  const { type } = container;
  const wanted = isDict(type) ? type.keyType : isList(type) ? type.element : given.type;
  const value = adapted(body, given, wanted);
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
  raiseNoOrder(body, operator, left, right);
  return truthConstant(body, false).id;
}

/** Whether the values are surely of two kinds. Instances of two classes can both be None. */
function areUnlike(left: ValueType, right: ValueType): boolean {
  if (isInstance(left) && isInstance(right)) return false;
  // Two of them can both be None, or of one type.
  if ([left, right].some((type) => isOptional(type) || isUnion(type))) return false;
  return kindOf(left) !== kindOf(right);
}

function kindOf(type: ValueType): string {
  if (isNumeric(type)) return "number";
  return isInstance(type) ? "instance" : nameOf(type);
}
