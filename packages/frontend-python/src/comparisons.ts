// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Comparisons of values of any type. */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { askAny, hasAny, hasAnyOutside, isObject } from "./any.js";
import { ORDERS } from "./any-code.js";
import type { PythonBody, PythonValue } from "./body.js";
import { type InstanceType, isInstance } from "./classes.js";
import { truthConstant } from "./constants.js";
import { ITERABLES_MODULE } from "./library.js";
import { isListValue } from "./lists.js";
import { refuse } from "./diagnostics.js";
import { type InstanceValue, isInstanceValue, isNotNone, isPresent, isSame, present } from "./instances.js";
import { elementsIn, readable } from "./long-tuples.js";
import type { PythonFunction } from "./module.js";
import { textsOrdered } from "./numbers.js";
import { isMixed, mixedType, plain, plainOrNone } from "./mixed-members.js";
import { EQUALS_OTHERS } from "./own-equality.js";
import { raiseForOperator, required, requiredForOperator } from "./operands.js";
import {
  isMissing,
  isOptional,
  nothing,
  isOptionalValue,
  mapped,
  type OptionalValue,
  withoutNothing,
} from "./optionals.js";
import { alikeTuples } from "./tuple-operations.js";
import { canHold, eachArm, heldBy, isUnion, isUnionValue } from "./unions.js";
import { areSame, askDict, isDict, isDictValue, isView } from "./dictionaries.js";
import { askSet, isSet, isSetValue, type SetValue } from "./sets.js";
import { callSpecial } from "./special-methods.js";
import type { ComparisonOperator, Expression, Node, OrderComparison } from "./syntax.js";
import { boxed, requireIdentity } from "./objects/conversions.js";
import { isNumber } from "./objects/integer-values.js";
import { comparedExactly } from "./objects/integers.js";
import { comparison as comparisonOfObjects } from "./objects/operations.js";
import { elementsOf, isTupleValue, type TupleValue } from "./tuples.js";
import { isCollection } from "./collection-type.js";
import { askDeque, isDequeValue } from "./deques.js";
import { nameOf } from "./type-names.js";
import { irTypeOf, isInt, isList, isNumeric, OBJECT, partsOf, type ValueType } from "./types.js";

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
      if ([isList, isDict, isCollection].some((is) => is(left.type)) && left.type === right.type)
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
  if (isInstanceValue(left) && left.type === right.type)
    // The code of the library compares what containers have inside.
    return unless(
      body,
      isNegated,
      (body.module.origin === "program" ? equalInstances : equalInside)(body, left, { ...right, type: left.type }, at),
    );
  if (isMixed(left) || isMixed(right))
    return equal(body, operator, plainOrNone(body, left), plainOrNone(body, right), at);
  if (isTupleValue(left) && isTupleValue(right)) return unless(body, isNegated, equalTuples(body, left, right, at));
  const tuples = alikeTuples(body, left, right);
  if (tuples) return equal(body, operator, elementsIn(tuples[0]), elementsIn(tuples[1]), at);
  if (isListValue(left) && left.type === right.type) {
    requireEquality(body, left.type.element, at);
    return unless(body, isNegated, body.callListPrelude("_equal_lists", left, right).id);
  }
  if (isListValue(left) && isListValue(right))
    return unless(body, isNegated, body.callLibrary(ITERABLES_MODULE, "_have_same", [left, right], at)!.id);
  if (isDictValue(left) && isDictValue(right)) return unless(body, isNegated, areSame(body, left, right, at).id);
  if (isSetValue(left) && isSetValue(right))
    return unless(body, isNegated, askSet(body, "_equal", [left, right], at).id);
  if (isDequeValue(left) && isDequeValue(right)) {
    requireEquality(body, left.type.element, at);
    return unless(body, isNegated, askDeque(body, "_equal", [left, right], at).id);
  }
  // Python asks the left one first.
  const toRight = (inside: PythonValue): IrValueId => equalElements(body, inside, right, at);
  const toLeft = (inside: PythonValue): IrValueId => equalElements(body, left, inside, at);
  if (isOptionalValue(left)) return unless(body, isNegated, equalOptional(body, left, right, toRight, at));
  if (isUnionValue(left)) return unless(body, isNegated, eachArm(body, left, "bool", toRight).id);
  if (isUnionValue(right)) return unless(body, isNegated, eachArm(body, right, "bool", toLeft).id);
  if (isOptionalValue(right)) return unless(body, isNegated, equalOptional(body, right, left, toLeft, at));
  if (areNeverEqual(left.type, right.type)) return truthConstant(body, isNegated).id;
  const areOfTwoKinds = areUnlike(left.type, right.type) || (isInstanceValue(left) && isInstanceValue(right));
  if (!areOfTwoKinds || ![left, right].every(({ type }) => canMeetOthers(type)))
    return refused(operator, left, right, at);
  return unless(body, isNegated, equalUnlike(body, left, right, at));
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
  const tuples = alikeTuples(body, left, right);
  if (tuples) return inOrder(body, operator, elementsIn(tuples[0]), elementsIn(tuples[1]), at);
  if (isSetValue(left) && isSetValue(right)) {
    const [less, more] = operator[0] === "<" ? [left, right] : [right, left];
    return askSet(body, operator.length === 1 ? "_less" : "_at_most", [less, more], at).id;
  }
  if (isDequeValue(left) && isDequeValue(right)) {
    const [one, other] = [left, right].map((deque) => askDeque(body, "_listed", [deque], at));
    return inOrder(body, operator, one!, other!, at);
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

function contains(body: PythonBody, of: PythonValue, given: PythonValue, at: Expression): IrValueId {
  const container = readable(required(body, of, "_none_contains_nothing"));
  const { type } = container;
  const canBeUnlike = isList(type) || isSet(type) || type === "str" || (isDict(type) && type.keyType === "str");
  if (hasAny(container) || (canBeUnlike && hasAny(given))) return askAny(body, "_contains", [container, given], at).id;
  if (isSetValue(container)) return setContains(body, container, given, at);
  if (type === "str" && isMixed(given)) return contains(body, container, plain(body, given), at);
  const holds = isDict(type) || isList(type) || isDequeValue(container);
  if (holds && isMixed(given) && !canHold(partsOf(type)[0]!, given.type)) {
    const inside = (value: PythonValue): IrValueId => contains(body, container, value, at);
    const member = plainOrNone(body, given);
    if (!isOptionalValue(member) || isOptional(partsOf(type)[0]!)) return inside(member);
    return mapped(body, member, "bool", inside, () => truthConstant(body, false).id).id;
  }
  const value = holds ? heldBy(body, type, 0, given) : given;
  if (isDictValue(container) && value.type === container.type.keyType)
    return askDict(body, "_contains", [container, value], at).id;
  if (isListValue(container) && value.type === container.type.element) {
    requireEquality(body, value.type, at);
    return body.callListPrelude("_contains", container, value).id;
  }
  if (isDequeValue(container) && value.type === container.type.element) {
    requireEquality(body, value.type, at);
    return askDeque(body, "_contains", [container, value], at).id;
  }
  if (container.type === "str" && value.type === "str") return body.callPrelude("_text_contains", container, value).id;
  if (isTupleValue(container)) {
    const element = elementsOf(body, container);
    const { elements } = container.type;
    const isThere = (index: number): IrValueId => equalParts(body, element(index), value, at);
    if (!elements.some(isInstance))
      return elements
        .map((_, index) => isThere(index))
        .reduce((left, right) => body.builder.emitBinary("i32.or", left, right, irTypeOf("bool")));
    // The code of the program that compares two instances only runs up to the first that is equal.
    const from = (index: number): IrValueId => {
      const same = isThere(index);
      if (index + 1 === elements.length) return same;
      return body.choose(
        "bool",
        same,
        () => same,
        () => from(index + 1),
      ).id;
    };
    return from(0);
  }
  return refuse(`'in' between ${value.type} and ${withoutNothing(of.type)} is not supported`, at);
}

/** A value of another type is no element. */
function setContains(body: PythonBody, set: SetValue, given: PythonValue, at: Expression): IrValueId {
  const inside = (value: PythonValue): IrValueId => askSet(body, "_contains", [set, value], at).id;
  const { element } = set.type;
  const missing = isOptional(element) ? () => inside(nothing(body, element)) : () => truthConstant(body, false).id;
  return isOptionalValue(given) ? mapped(body, given, "bool", inside, missing).id : inside(given);
}

/** `isEqual`: whether what is in `value` is equal to `other`. */
const equalOptional = (
  body: PythonBody,
  value: OptionalValue,
  other: PythonValue,
  isEqual: (inside: PythonValue) => IrValueId,
  at: Node,
): IrValueId => mapped(body, value, "bool", isEqual, () => equalToNone(body, other, at)).id;

function equalTuples(body: PythonBody, left: TupleValue, right: TupleValue, at: Expression): IrValueId {
  const { length } = left.type.elements;
  if (length !== right.type.elements.length) return truthConstant(body, false).id;
  const [ofLeft, ofRight] = [elementsOf(body, left), elementsOf(body, right)];
  const from = (index: number): IrValueId => {
    const same = equalParts(body, ofLeft(index), ofRight(index), at);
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
    return body.choose("bool", equalParts(body, one, other, at), next, decide).id;
  };
  return from(0);
}

/** Values of two kinds are never equal. */
function equalElements(body: PythonBody, left: PythonValue, right: PythonValue, at: Expression): IrValueId {
  return areNeverEqual(left.type, right.type) ? truthConstant(body, false).id : equal(body, "==", left, right, at);
}

/** Only the run knows whether the program gets to elements that have no order. */
function orderedElements(
  body: PythonBody,
  operator: OrderComparison,
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): IrValueId {
  const hasNoOrder =
    isInstanceValue(left) &&
    !mixedType(left.type) &&
    left.type === right.type &&
    !orderOf(left.type, operator).some(Boolean);
  if (!hasNoOrder && !areUnlike(left.type, right.type)) return inOrder(body, operator, left, right, at);
  raiseForOperator(body, "_no_order", operator, [left, right], at);
  return truthConstant(body, false).id;
}

function hasOwnEquality(type: InstanceType): boolean {
  const method = type.special("__eq__");
  return method !== undefined && !method.definition.isWritten;
}

/** An `__eq__` of the program can take any value for something. */
const areNeverEqual = (left: ValueType, right: ValueType): boolean =>
  areUnlike(left, right) && ![left, right].some((type) => isInstance(type) && hasOwnEquality(type));

/** Whether the values are surely of two kinds. Instances of two classes can both be None. */
function areUnlike(left: ValueType, right: ValueType): boolean {
  if (left === OBJECT || right === OBJECT || (isInstance(left) && isInstance(right))) return false;
  // Two of them can both be None, or of one type.
  if ([left, right].some((type) => isOptional(type) || isUnion(type))) return false;
  return kindOf(left) !== kindOf(right);
}

function kindOf(given: ValueType): string {
  const type = mixedType(given) ?? given;
  if (isNumeric(type) || isInt(type)) return "number";
  if (isDict(type)) return "dict";
  // The keys and the entries of a dictionary can be equal to a set.
  if (isSet(type) || (isView(type) && type.kind !== "values")) return "set";
  return isInstance(type) ? "instance" : nameOf(type);
}

/** The prelude compares the elements of lists, at no place in the program: here is the one that needs it. */
function requireEquality(body: PythonBody, type: ValueType, at: Node): void {
  const method = isInstance(type) && type.special("__eq__");
  if (method) body.useOfCallee(method, at);
  else if (!isInstance(type)) for (const each of partsOf(type)) requireEquality(body, each, at);
}

/** Whether the code of the program, if there is any, can compare an instance of `type` with a value of any other type. */
const canMeetOthers = (type: ValueType): boolean =>
  !isInstance(type) || !hasOwnEquality(type) || type.hasMethod(EQUALS_OTHERS);

/** Two values of which at least one is an instance, and the other one is none of its class. */
function equalUnlike(body: PythonBody, left: PythonValue, right: PythonValue, at: Node): IrValueId {
  const areNone = (): IrValueId =>
    isInstanceValue(left) && isInstanceValue(right)
      ? body.choose(
          "bool",
          isNotNone(body, left),
          () => truthConstant(body, false).id,
          () => unless(body, true, isNotNone(body, right)),
        ).id
      : truthConstant(body, false).id;
  return askedForOthers(body, left, at, () => askedForOthers(body, right, at, areNone));
}

/** Whether a value of `type` that is not None can be equal to it: an `__eq__` of the program says so. */
export const canEqualNone = (type: ValueType): boolean => {
  const inside = withoutNothing(type);
  return isUnion(inside) ? inside.arms.some(canEqualNone) : isInstance(inside) && inside.hasMethod(EQUALS_OTHERS);
};

/** Whether `value == None`, where `value` can have an `__eq__` for that. */
export function equalToNone(body: PythonBody, value: PythonValue, at: Node): IrValueId {
  if (isOptionalValue(value) && !canEqualNone(value.type)) return isMissing(body, value);
  const inside = (each: PythonValue): IrValueId => equalToNone(body, each, at);
  if (isOptionalValue(value)) return mapped(body, value, "bool", inside, () => truthConstant(body, true).id).id;
  if (isUnionValue(value)) return eachArm(body, value, "bool", inside).id;
  if (!isInstanceValue(value)) return truthConstant(body, false).id;
  return askedForOthers(body, value, at, () => unless(body, true, isNotNone(body, value)));
}

/** What the `__eq__` of `value`, if it has one, says about a value that is no instance of its class. */
function askedForOthers(body: PythonBody, value: PythonValue, at: Node, otherwise: () => IrValueId): IrValueId {
  const method = isInstanceValue(value) && value.type.hasMethod(EQUALS_OTHERS) && value.type.special(EQUALS_OTHERS);
  return method ? asked(body, method, [value as InstanceValue], at, otherwise) : otherwise();
}

/** What `method` of the instance `one` says about `others`; `otherwise` for None and for `NotImplemented`. */
function asked(
  body: PythonBody,
  method: PythonFunction,
  [one, ...others]: readonly [InstanceValue, ...InstanceValue[]],
  at: Node,
  otherwise: () => IrValueId,
): IrValueId {
  const ask = (): IrValueId => {
    const args = [present(body, one), ...others];
    if (!method.definition.canPass) return callSpecial(body, method, args, at).id;
    return mapped(body, body.call(method, args, at) as OptionalValue, "bool", ({ id }) => id, otherwise).id;
  };
  return isPresent(body, one) ? ask() : body.choose("bool", isNotNone(body, one), ask, otherwise).id;
}

/** Without `__eq__`, two instances are equal if they are the same. None leaves the answer to the other one. */
function equalInstances(body: PythonBody, left: InstanceValue, right: InstanceValue, at: Node): IrValueId {
  const method = left.type.special("__eq__");
  if (!method) return isSame(body, left, right);
  const both = (): IrValueId => (method.definition.canPass ? isSame(body, left, right) : truthConstant(body, true).id);
  return asked(body, method, [left, right], at, () => asked(body, method, [right, left], at, both));
}

/** Two instances inside of containers: Python only asks whether they are equal if they are not the same. */
const equalInside = (body: PythonBody, left: InstanceValue, right: InstanceValue, at: Node): IrValueId =>
  left.type.special("__eq__")
    ? body.choose(
        "bool",
        isSame(body, left, right),
        () => truthConstant(body, true).id,
        () => equalInstances(body, left, right, at),
      ).id
    : isSame(body, left, right);

const equalParts = (body: PythonBody, left: PythonValue, right: PythonValue, at: Expression): IrValueId =>
  isInstanceValue(left) && left.type === right.type
    ? equalInside(body, left, { ...right, type: left.type }, at)
    : equalElements(body, left, right, at);

const METHODS = {
  "<": ["__lt__", "__gt__"],
  "<=": ["__le__", "__ge__"],
  ">": ["__gt__", "__lt__"],
  ">=": ["__ge__", "__le__"],
} as const satisfies Record<OrderComparison, readonly [string, string]>;

/** The methods of the left and of the right one of two instances that can answer `operator`. */
const orderOf = (type: InstanceType, operator: OrderComparison): readonly (PythonFunction | undefined)[] =>
  METHODS[operator].map((name) => type.special(name));

/** The order of two instances; undefined if their class has none. Python asks the right one if the left one cannot tell. */
function ordered(
  body: PythonBody,
  operator: OrderComparison,
  left: InstanceValue,
  right: InstanceValue,
  at: Node,
): IrValueId | undefined {
  const [ofLeft, ofRight] = orderOf(left.type, operator);
  if (!ofLeft && !ofRight) return undefined;
  const requirePresent = (value: InstanceValue): InstanceValue => {
    if (isPresent(body, value)) return value;
    body.rarely(body.builder.emitRefIsNull(value.id), () =>
      raiseForOperator(body, "_no_order", operator, [left, right], at),
    );
    return present(body, value);
  };
  const ask = (method: PythonFunction, one: InstanceValue, other: InstanceValue): IrValueId =>
    callSpecial(body, method, [requirePresent(one), other], at).id;
  // What Python writes takes no None from either side, and the report has to name `operator`.
  if (left.type.definition.data?.isOrdered) return ask(ofLeft!, left, requirePresent(right));
  if (!ofLeft) return ask(ofRight!, right, left);
  if (!ofRight) return ask(ofLeft, left, right);
  return asked(body, ofLeft, [left, right], at, () => ask(ofRight, right, left));
}
