// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions as IR. */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { irBool } from "@loopdive/js2-core/ir/numeric/boolean-brand.js";
import { askAny, hasAny, withMethod } from "./any.js";
import { SUMS } from "./any-code.js";
import { boundArguments, builtinArguments } from "./arguments.js";
import { canBeTooLong, combined } from "./bits.js";
import type { ListValue, Lowering, PythonBody, PythonValue } from "./body.js";
import { builtin, print } from "./builtins.js";
import { isInstance, methodName } from "./classes.js";
import { commonType } from "./common-types.js";
import { canEqualNone, comparison, equalToNone } from "./comparisons.js";
import { comprehension, isGenerator } from "./comprehensions.js";
import { indexed, indexType, joined, sliced, truth } from "./containers.js";
import { numberConstant, textConstant, truthConstant } from "./constants.js";
import { isListValue, newList } from "./lists.js";
import { isLiteral, lowerDict, lowerList, MAX_ELEMENTS, typeOfOther, typeWithin } from "./literals.js";
import { refuse } from "./diagnostics.js";
import { newException, objectOf } from "./exception-values.js";
import { callGeneric, callInstance, decided, type GenericFunction } from "./generic.js";
import { withoutStars } from "./constant-tuples.js";
import { callFormat, formattedText, percentFormatted } from "./formats.js";
import { callListMethod, callTupleMethod } from "./list-methods.js";
import { elementsIn, isAnyTuple, isLongTuple, tupleFrom } from "./long-tuples.js";
import { callTextMethod } from "./text-methods.js";
import { callOf } from "./loops.js";
import {
  argumentOf,
  construct,
  forTypeScript,
  isInstanceValue,
  none,
  readField,
  receiverOf,
  staticMethod,
} from "./instances.js";
import { iterableCall, lowerForLibrary } from "./iteration.js";
import { isLambda, noteUsedNow } from "./lambda-type.js";
import { callLambda, isLambdaValue, type LambdaValue, newLambda } from "./lambdas.js";
import type { PythonFunction, PythonModule } from "./module.js";
import { calculated, intConstant, isCalculable, MAX_INT, negated, numberOf } from "./numbers.js";
import { boxed, unboxed } from "./objects/conversions.js";
import { lowerDisplay, lowerWithObjects, objectArguments } from "./objects/expressions.js";
import { typedOr } from "./objects/fallback.js";
import { isInteger, isNumber, shortInteger } from "./objects/integer-values.js";
import { calculatedExactly, floatOfInteger, integerConstant } from "./objects/integers.js";
import { typeNamed } from "./objects/names.js";
import { attribute, callBuiltin, callMethod } from "./objects/operations.js";
import {
  isNothing,
  isOptional,
  NONE,
  nothing,
  nothingOf,
  withoutNothing,
  type OptionalValue,
  unboxed as present,
} from "./optionals.js";
import { factsWhere, isOfType, typeTest } from "./narrowing.js";
import { asLongTuple, joinedTuples } from "./tuple-operations.js";
import { adapted, heldBy, isAny, sought } from "./unions.js";
import { callDictMethod, internalDictCall } from "./dictionary-methods.js";
import { callDequeMethod, internalDequeCall } from "./deque-methods.js";
import { askDeque, isDequeValue } from "./deques.js";
import { isDictValue } from "./dictionaries.js";
import {
  COLLECTIONS_MODULE,
  DATACLASSES_MODULE,
  FUNCTOOLS_MODULE,
  isOwnCode,
  libraryNumber,
  OPERATOR_MODULE,
} from "./library.js";
import { classCall, dictCall } from "./collection-classes.js";
import { ofCounters } from "./counters.js";
import { newPartial } from "./partials.js";
import { isGetter, newGetter } from "./getters.js";
import { functionOfLibrary } from "./library-calls.js";
import { runtimeCall } from "./runtime-calls.js";
import { callSetMethod, lowerSet, setCall } from "./set-methods.js";
import { internalSetCall, isSetValue, ofSets } from "./sets.js";
import {
  isBitOperator,
  type ArithmeticOperator,
  type ComparisonOperator,
  MAPPING,
  SEQUENCE,
  type Expression,
  type ExpressionOf,
  type Node,
} from "./syntax.js";
import { expectedFor, placed } from "./places.js";
import { match } from "./open-types.js";
import { isMixed, plain } from "./mixed-members.js";
import { internalDataCall, replaced } from "./data-instances.js";
import { required, requiredForOperator } from "./operands.js";
import { nameOfType } from "./type-names.js";
import { isTuple, newTuple } from "./tuples.js";
import {
  INTEGER,
  irTypeOf,
  isCounted,
  isList,
  isNumeric,
  OBJECT,
  type ValueType,
  holdsObjects,
  partsOf,
} from "./types.js";

const BEYOND_INT = "an integer beyond 2**53 - 1 is not supported";

type Lower<K extends Expression["kind"]> = (
  body: PythonBody,
  expression: ExpressionOf<K>,
  expected?: ValueType,
) => PythonValue;

const unsupported =
  (what: string) =>
  (_: PythonBody, at: Node): never =>
    refuse(`${what} not supported`, at);

const LOWER: { readonly [K in Expression["kind"]]: Lower<K> } = {
  tuple: (body, { elements, ...at }, expected) => {
    const long = expected && withoutNothing(expected);
    if (long && isLongTuple(long))
      return tupleFrom(lowerList(body, { ...at, kind: "list", elements }, long.list) as ListValue);
    if (!elements.length) refuse("an empty tuple needs a type here: name: tuple[int, ...] = ()", at);
    if (elements.length > MAX_ELEMENTS) refuse(`a tuple of more than ${MAX_ELEMENTS} elements is not supported`, at);
    const types = expected && isTuple(expected) ? expected.elements : [];
    return newTuple(
      body,
      elements.map((each, index) =>
        lowerExpression(body, each, types[index] ?? (each.kind === "none" ? body.module.any : undefined)),
      ),
    );
  },
  set: lowerSet,
  dict: lowerDict,
  ellipsis: unsupported("'...' is"),
  named: unsupported("':=' is"),
  starred: unsupported("'*' in front of a value is"),
  slice: unsupported("a slice outside of [ ] is"),
  comprehension: (body, at, expected) =>
    isGenerator(at)
      ? refuse("a generator expression is only supported in a call such as sum(…)", at)
      : comprehension(body, at, expected),
  lambda: (body, at) => newLambda(body, at),
  await: unsupported("'await' in typed code is"),
  yield: unsupported("'yield' as a value or outside of a function is"),
  formatted: unsupported("a format outside of an f-string is"),
  int: (body, at) => {
    if (at.value <= MAX_INT) return intConstant(body, at.value);
    if (!body.objects || !at.text) return refuse(BEYOND_INT, at);
    return integerConstant(body, BigInt(at.text));
  },
  imaginary: unsupported("an imaginary literal outside staged evaluation is"),
  float: (body, { value }) => ({ ...numberConstant(body, value), literal: value }),
  bool: (body, { value }) => truthConstant(body, value),
  none: (body, at) => body.objects?.none(body) ?? refuse("None needs a type here: name: int | None = None", at),
  bytes: (body, at) => body.objects?.bytes(body, at.value) ?? refuse("bytes literals need CPython's objects", at),
  str: (body, at) => {
    // The runtime's strings are UTF-16: only without surrogates does one element stand for one character.
    if (/[\ud800-\udfff]/.test(at.value)) refuse("characters beyond U+FFFF are not supported", at);
    return textConstant(body, at.value);
  },
  name: (body, at) => {
    if (at.name === SEQUENCE || at.name === MAPPING)
      refuse("a pattern with brackets or braces needs a value that is known to be a list, a tuple or a dict", at);
    // A constant of a library is one of its variables, too.
    const float = body.isLocal(at.name) ? undefined : body.module.floats.get(at.name);
    if (float !== undefined) return numberConstant(body, float);
    if (body.isOwnName(at.name)) return body.read(at.name, at);
    if (at.name === "__name__") return textConstant(body, body.module.moduleName);
    return typeNamed(body, at.name) ?? body.read(at.name, at);
  },
  list: lowerList,
  format: (body, at) =>
    at.template
      ? refuse("template strings require evaluated Python", at)
      : formattedText(body, at.parts, (value) => lowerExpression(body, value)),
  plus: unsupported("'+' in front of a value is"),
  invert: (body, at) => {
    const value = plain(body, lowerExpression(body, at.operand));
    if (value.type !== "int" && value.type !== "bool" && !isInteger(value))
      refuse(`'~' of a ${value.type} is not supported`, at);
    return operated(body, "-", intConstant(body, -1), value, at);
  },
  negate: (body, { operand }) => {
    const value = required(body, lowerExpression(body, operand), "_none_not_negative");
    if (hasAny(value)) return askAny(body, "_negative", [value], operand);
    if (isInteger(value)) return operated(body, "-", intConstant(body, 0), value, operand);
    if (!isNumeric(value.type)) refuse(`'-' of a ${value.type} is not supported`, operand);
    return negated(body, numberOf(body, value));
  },
  not: (body, at) => ({ type: "bool", id: lowerCondition(body, at) }),
  arithmetic: (body, at) =>
    at.operator === "%" && at.left.kind === "str"
      ? percentFormatted(body, at.left.value, lowerExpression(body, at.right), at)
      : operated(body, at.operator, lowerExpression(body, at.left), lowerExpression(body, at.right), at),
  and: (body, at) => shortCircuit(body, at),
  or: (body, at) => shortCircuit(body, at),
  comparison: (body, at) => {
    const next = (left: PythonValue, index: number): PythonValue => {
      const operand = at.operands[index + 1]!;
      const operator = at.operators[index]!;
      const missing = index + 1 === at.operators.length && comparedToNothing(body, operator, left, operand);
      if (missing) return missing;
      // Only a literal gets its type from the other side: a comparison converts nothing.
      const right = lowerExpression(body, operand, isLiteral(body, operand) ? left.type : undefined);
      const result = comparison(body, operator, left, right, at);
      if (index + 1 === at.operators.length) return result;
      return body.choose(
        "bool",
        result.id,
        () => next(right, index + 1).id,
        () => result.id,
      );
    };
    return lowerNothingIn(body, at) ?? next(lowerExpression(body, at.operands[0]!), 0);
  },
  conditional: (body, at, expected) => {
    const { condition, whenTrue, whenFalse } = at;
    const known = decided(body, condition);
    if (known !== undefined) return lowerExpression(body, known ? whenTrue : whenFalse, expected);
    const arm = (value: Expression, outcome: boolean, type: ValueType | undefined) =>
      body.where(factsWhere(body, condition, outcome), () => lowerExpression(body, value, type));
    const wanted =
      expected ?? typeOfOther(body, whenTrue, whenFalse, (each) => arm(each, each === whenTrue, undefined));
    return chosen(
      body,
      at,
      lowerCondition(body, condition),
      () => arm(whenTrue, true, wanted),
      (type) => arm(whenFalse, false, wanted ?? (isLiteral(body, whenFalse) ? type : undefined)),
    );
  },
  attribute: (body, at) => {
    const typed = at.name === "__name__" ? callOf(body, at.object, "type") : undefined;
    if (typed?.args.length === 1) return nameOfType(body, lowerExpression(body, typed.args[0]!), at);
    const module = body.libraryNamed(at.object);
    const number = module && (libraryNumber(module.name, at.name) ?? module.floats.get(at.name));
    if (number !== undefined) return numberConstant(body, number);
    if (module) refuse(`${module.name}.${at.name} is not supported as a value`, at);
    const own = body.unfinished(at.object, at.name);
    if (own) body.checkBound(own.initialization.keyOf(at.name), at);
    const object = own?.self ?? lowerExpression(body, at.object);
    if (isDequeValue(object) && at.name === "maxlen") return askDeque(body, "_maxlen", [object], at);
    return object.type === OBJECT
      ? attribute(body, object, at.name, at)
      : readField(body, object, at.argument === undefined ? at.name : argumentOf(object, at.argument, at), at);
  },
  index: (body, at) => {
    const object = lowerExpression(body, at.object);
    if (at.index.kind !== "slice")
      return indexed(body, object, lowerExpression(body, at.index, indexType(object.type)), at);
    const { start, stop, step } = at.index;
    const bounds = [start, stop, step].map((each) =>
      each && each.kind !== "none" ? lowerExpression(body, each) : undefined,
    );
    return sliced(body, object, bounds, at);
  },
  call: (body, at, expected) =>
    lowerCall(body, at, expected) ??
    body.objects?.none(body) ??
    refuse("this call returns None, which is no value here", at),
};

/**
 * `expected`: the type the context asks for, which only an empty list and None need, or `object`: the value is one. The
 * value can be an object whatever is expected.
 */
export function lowerExpression(body: PythonBody, expression: Expression, expected?: ValueType): PythonValue {
  if (!body.objects) return lowerTyped(body, expression, expected);
  const isObject = expected === OBJECT;
  const typed = (): PythonValue => {
    const value = (isObject && lowerDisplay(body, expression)) || lowerTyped(body, expression, expected);
    return value.type !== OBJECT && holdsObjects(value.type)
      ? refuse(`a value of type ${value.type} is not supported`, expression)
      : value;
  };
  const withObjects = (): PythonValue =>
    lowerWithObjects(body, expression) ?? boxed(body, lowerTyped(body, expression, OBJECT), expression);
  const value = { ...typedOr(body, expression, typed, withObjects), source: expression };
  return isObject ? boxed(body, value, expression) : value;
}

function lowerTyped(body: PythonBody, expression: Expression, expected?: ValueType): PythonValue {
  const lower = LOWER[expression.kind] as Lower<Expression["kind"]>;
  // The parts of a condition become what is expected themselves.
  if (!expected || expression.kind === "conditional") return lower(body, expression, expected);
  const missing = nothingOf(body, expression);
  if (missing === NONE && isInstance(expected)) return none(body, expected);
  if (isOptional(expected) && missing === expected.nothing) return nothing(body, expected);
  return adapted(body, lower(body, expression, typeWithin(body, expression, expected)), expected);
}

/** `None in values`, where the type of the values says of which type None is; undefined for another comparison. */
function lowerNothingIn(body: PythonBody, at: ExpressionOf<"comparison">): PythonValue | undefined {
  const { operands, operators } = at;
  const [left, right] = operands;
  if (left!.kind !== "none" || operators.length > 1 || !["in", "not in"].includes(operators[0]!)) return undefined;
  const values = lowerExpression(body, right!);
  const [element] = partsOf(values.type);
  return comparison(body, operators[0]!, lowerExpression(body, left!, element), values, at);
}

/** `value is None`, or the same for another nothing; undefined for a comparison of two values. */
function comparedToNothing(
  body: PythonBody,
  operator: ComparisonOperator,
  value: PythonValue,
  other: Expression,
): PythonValue | undefined {
  const isEquality = operator === "==" || operator === "!=";
  const missing = isEquality || operator === "is" || operator === "is not" ? nothingOf(body, other) : undefined;
  if (missing === undefined) return undefined;
  const isAsked = isEquality && missing === NONE && canEqualNone(value.type);
  const id = isAsked ? equalToNone(body, value, other) : isNothing(body, value, missing);
  if (id === undefined) return undefined;
  const isNegated = operator === "is not" || operator === "!=";
  return { type: "bool", id: isNegated ? body.builder.emitUnary("i32.eqz", id, irBool()) : id };
}

/** Whether `expression` is true, whose parts can be of different types. */
export function lowerCondition(body: PythonBody, expression: Expression): IrValueId {
  const { builder } = body;
  if (expression.kind === "not")
    return builder.emitUnary("i32.eqz", lowerCondition(body, expression.operand), irBool());
  if (expression.kind !== "and" && expression.kind !== "or") return truth(body, lowerExpression(body, expression));
  const left = lowerCondition(body, expression.left);
  const right = (): IrValueId =>
    body.where(factsWhere(body, expression.left, expression.kind === "and"), () =>
      lowerCondition(body, expression.right),
    );
  return expression.kind === "and"
    ? body.choose("bool", left, right, () => left).id
    : body.choose("bool", left, () => left, right).id;
}

/**
 * The value of `expression`, which has to be of the type `type`. `isForeign`: it goes to TypeScript, whose numbers can be
 * any of Python's, also in a list.
 */
export function lowerAs(
  body: PythonBody,
  expression: Expression,
  type: ValueType,
  what: string,
  isForeign = false,
): PythonValue {
  if (isForeign && expression.kind === "list" && isList(type)) {
    const { element } = type;
    const values = expression.elements.map((each) => lowerAs(body, each, element, `an element of ${what}`, true));
    return newList(body, type, values);
  }
  return declared(body, lowerExpression(body, expression, type), type, expression, what, isForeign);
}

/** The value of `expression` as the part `index` of `container`, for which that can become one with long integers. */
export function lowerPart(
  body: PythonBody,
  expression: Expression,
  container: ValueType,
  index: number,
  what: string,
  isSought = false,
): PythonValue {
  const type = partsOf(container)[index]!;
  const value = lowerExpression(body, expression, type);
  const given = heldBy(body, container, index, isSought ? sought(body, type, value) : value);
  return declared(body, given, type, expression, what);
}

function declared(
  body: PythonBody,
  given: PythonValue,
  type: ValueType,
  expression: Expression,
  what: string,
  isForeign = false,
): PythonValue {
  if (given.type === OBJECT) return type === OBJECT ? given : unboxed(body, given, type, expression);
  if (isInteger(given) && type === "int" && expression.kind === "int") refuse(BEYOND_INT, expression);
  const isFitting = isOptional(type) || given.type === type || isMixed(given);
  const present = isFitting ? given : required(body, given, "_none_not_expected", `${type}`);
  // The declaration has the bound of `int`.
  const short = isInteger(present) && type !== INTEGER ? adapted(body, shortInteger(body, present), type) : present;
  const value = isForeign ? forTypeScript(short, type) : short;
  if (value.type !== type) {
    const advice = isMixed(value) ? ": write '.value' behind it" : "";
    refuse(`${what} has to be of type ${type}, not ${value.type}${advice}`, expression);
  }
  return value;
}

/** `left operator right` for values of any type. `written`: the operator as the program writes it. */
export function operated(
  body: PythonBody,
  operator: ArithmeticOperator,
  first: PythonValue,
  second: PythonValue,
  at: Expression,
  written: string = operator,
): PythonValue {
  const ofAny = hasAny(first, second) ? SUMS[operator] : undefined;
  if (ofAny) return askAny(body, ofAny, [first, second], at);
  const [left, right] = requiredForOperator(body, "_no_operation", written, [first, second], at);
  if (isNumber(left) && isNumber(right)) {
    const hasLong = isInteger(left) || isInteger(right);
    const hasFloat = left.type === "float" || right.type === "float";
    if (hasLong && hasFloat)
      return operated(body, operator, floatOfInteger(body, left), floatOfInteger(body, right), at);
    const canGetLong = isBitOperator(operator)
      ? body.hasLongIntegers && canBeTooLong(operator, left, right)
      : !isCalculable(operator, left, right, body.hasLongIntegers);
    if (hasLong || (body.objects && canGetLong)) {
      const exact = hasFloat ? undefined : calculatedExactly(body, operator, [left, right], at);
      return exact ?? refuse(`'${operator}' with integers of any length is not supported`, at);
    }
    if (!isBitOperator(operator)) return calculated(body, operator, [left, right], at);
    if (!hasFloat) return combined(body, operator, left, right);
  }
  if (operator === "+" && left.type === "str" && right.type === "str") return joined(body, [left.id, right.id]);
  match(body.runtime?.knowledge, left.type, right.type);
  if (operator === "+" && isListValue(left) && left.type === right.type)
    return body.callListPrelude("_joined", left, right);
  const tuple = operator === "+" && joinedTuples(body, left, right);
  if (tuple) return tuple;
  const ofBoth = ofSets(body, operator, left, right, at) ?? ofCounters(body, operator, left, right, at);
  if (ofBoth) return ofBoth;
  if (operator === "+" && isDequeValue(left) && left.type === right.type)
    return askDeque(body, "_sum", [left, right], at);
  if (operator === "*") {
    const [sequence, times] = left.type === "int" || isInteger(left) ? [right, left] : [left, right];
    const count = shortInteger(body, times, "_count_too_long");
    if (count.type === "int" && isListValue(sequence)) return body.callListPrelude("_repeated", sequence, count);
    if (count.type === "int" && isDequeValue(sequence)) return askDeque(body, "_repeated", [sequence, count], at);
    const tuple = count.type === "int" && asLongTuple(body, sequence, at);
    if (tuple) return { ...tuple, id: body.callListPrelude("_repeated", elementsIn(tuple), count).id };
    if (count.type === "int" && sequence.type === "str") return body.callPrelude("_repeated_text", sequence, count);
  }
  return refuse(`'${operator}' between ${left.type} and ${right.type} is not supported`, at);
}

/** One of two values, in a type for both. `whenFalse` gets the type of the other one, which a literal can need. */
function chosen(
  body: PythonBody,
  at: Expression,
  condition: PythonValue["id"],
  whenTrue: () => PythonValue,
  whenFalse: (type: ValueType) => PythonValue,
): PythonValue {
  const { builder, ownership, objects } = body;
  const isObject = objects?.knowledge.reasonFor(at) !== undefined;
  const arm = (lower: () => PythonValue): Arm => {
    let value!: PythonValue;
    const instructions = builder.collectBodyInstrs(() => {
      value = ownership.within(() => (isObject ? boxed(body, lower(), at) : lower()));
    });
    return { value, instructions };
  };
  const then = arm(whenTrue);
  const otherwise = arm(() => whenFalse(then.value.type));
  const type = commonType(body.module, [then.value.type, otherwise.value.type], false)!;
  const [ifTrue, ifFalse] = [then, otherwise].map(({ value, instructions }): Arm => {
    if (value.type === type) return { value, instructions };
    const held = arm(() => adapted(body, value, type));
    if (held.value.type !== type) refuse("both values have to be of one type", at);
    return { value: held.value, instructions: [...instructions, ...held.instructions] };
  });
  const id = builder.emitIfElse({
    cond: condition,
    then: ifTrue!.instructions,
    thenValue: ifTrue!.value.id,
    else: ifFalse!.instructions,
    elseValue: ifFalse!.value.id,
    resultType: irTypeOf(type),
  });
  if (isCounted(type)) return ownership.own(id, type);
  return { type, id, isNot: ifTrue!.value.isNot?.filter((kind) => ifFalse!.value.isNot?.includes(kind)) };
}

interface Arm {
  readonly value: PythonValue;
  readonly instructions: ReturnType<PythonBody["builder"]["collectBodyInstrs"]>;
}

function shortCircuit(body: PythonBody, at: ExpressionOf<"and" | "or">): PythonValue {
  const left = lowerExpression(body, at.left);
  const isAnd = at.kind === "and";
  // `left or right` is only `left` if that is not None.
  const type = isAnd ? left.type : withoutNothing(left.type);
  const kept = (): PythonValue => (type !== left.type ? present(body, left as OptionalValue) : left);
  const right = (): PythonValue =>
    body.where(factsWhere(body, at.left, isAnd), () =>
      lowerExpression(body, at.right, isLiteral(body, at.right) ? type : undefined),
    );
  const condition = truth(body, left);
  return isAnd ? chosen(body, at, condition, right, kept) : chosen(body, at, condition, kept, right);
}

/** Undefined: the call returns None. */
export function lowerCall(
  body: PythonBody,
  given: ExpressionOf<"call">,
  expected?: ValueType,
): PythonValue | undefined {
  const at = withoutStars(body, given);
  const { callee } = at;
  if (callee.kind === "attribute") return lowerAttributeCall(body, at, callee, expected);
  const made = setCall(body, at, expected) ?? dictCall(body, at, expected);
  if (made) return made;
  if (callee.kind !== "name") {
    noteUsedNow(callee);
    const value = lowerExpression(body, callee);
    return isLambdaValue(value) ? callLambda(body, value, at) : refuse("only a function can be called", at);
  }
  const constant = body.constants.get(callee.name);
  if (constant && body.isLocal(callee.name)) body.checkBound(callee.name, callee);
  if (constant?.kind === "function") return callNamed(body, constant.module, constant.name, at);
  if (body.isVariable(callee.name)) {
    const type = body.typeOf(callee.name);
    if (!type || !isLambda(type)) refuse(`'${callee.name}' is a variable, no function`, at);
    return callLambda(body, body.read(callee.name, callee) as LambdaValue, at);
  }
  return callNamed(body, body.module, callee.name, at, expected);
}

/** Call a function of Python's library. */
function callLibrary(
  body: PythonBody,
  generic: GenericFunction,
  at: ExpressionOf<"call">,
  expected: ValueType | undefined,
): PythonValue | undefined {
  const { module, definition } = generic;
  if (module.name === COLLECTIONS_MODULE) return classCall(body, generic, at, expected);
  if (module.name === DATACLASSES_MODULE && definition.name !== "asdict") {
    if (definition.name !== "replace") refuse(`${definition.name}() is only supported in front of or in a class`, at);
    return replaced(body, at, (value, type, { name }) => lowerAs(body, value, type, `the field '${name}'`));
  }
  if (module.name === FUNCTOOLS_MODULE && definition.name !== "reduce") {
    if (definition.name === "partial") return newPartial(body, at);
    const use = definition.name === "cmp_to_key" ? "as the key of sorted() and sort()" : "in front of a function";
    refuse(`${definition.name}() is only supported ${use}`, at);
  }
  if (module.name === OPERATOR_MODULE && isGetter(definition.name)) return newGetter(body, definition.name, at);
  return callGeneric(body, generic, at, (arg) => lowerForLibrary(body, arg, module));
}

/** What the modules of the library can call that no program can. */
const INTERNAL_CALLS = [internalDictCall, internalSetCall, internalDequeCall, internalDataCall];

/** Call what `name` means in `module`. */
function callNamed(
  body: PythonBody,
  module: PythonModule,
  name: string,
  at: ExpressionOf<"call">,
  expected?: ValueType,
): PythonValue | undefined {
  const generic = module.generic(name);
  if (generic) {
    body.useOfCallee({ module, name }, at);
    return callLibrary(body, generic, at, expected);
  }
  const own = callOwn(body, module, name, at);
  if (own) return own.result;
  const type = module.class(name);
  if (type) {
    const initializer = type.method("__init__");
    if (!initializer && !type.isForeign && at.args.length + at.keywords.length)
      refuse(`${name}() takes no arguments`, at);
    return construct(body, type, initializer ? argumentsOf(body, at, name, initializer, 1) : [], at);
  }
  for (const call of INTERNAL_CALLS) {
    const internal = call(body, name, at);
    if (internal) return internal;
  }
  const exception = newException(body, name, at, (arg) => lowerExpression(body, arg));
  if (exception) return objectOf(body, exception, at);
  const iterable = iterableCall(body, name, at);
  if (iterable) return iterable;
  const test = typeTest(body, at);
  if (test) {
    const value = lowerExpression(body, test.value);
    if (value.type === OBJECT) return callBuiltin(body, name, objectArguments(body, name, at));
    return { type: "bool", id: isOfType(body, value, test.matches) };
  }
  if (name === "print") {
    // Printing only joins and writes the text. No indexing by UTF-16
    // units can split a supplementary character in a literal here.
    const shown = (arg: Expression) =>
      arg.kind === "str" && !/[\ud800-\udfff]/u.test(arg.value)
        ? textConstant(body, arg.value)
        : lowerExpression(body, arg);
    const args = at.args.map(shown);
    const keywords = at.keywords.map(
      ({ name, value }) => [name ?? refuse("'**' in a call is not supported", value), shown(value)] as const,
    );
    print(body, args, new Map(keywords), at);
    return undefined;
  }
  const takesMembers = ["bool", "max", "min", "repr", "str"].includes(name);
  const args = builtinArguments(name, at).map((arg) => {
    const value = lowerExpression(body, arg);
    return takesMembers ? value : plain(body, value);
  });
  const call = builtin(name);
  if (call) return call(body, args, at);
  const inside = runtimeCall(body, name, args, at);
  if (inside) return inside;
  if (isOwnCode(module.name)) {
    if (name === "_plain") return args[0];
    if (name === "_type_name") return nameOfType(body, args[0]!, at);
    const support = body.prelude.function(name);
    const wrong = support?.parameters.findIndex((type, index) => type !== args[index]?.type) ?? -1;
    if (wrong >= 0) refuse(`${name}() with a value of type ${args[wrong]?.type} is not supported`, at);
    if (support) return body.call(support, args, at);
  }
  return refuse(`the function '${name}' is not defined or not supported`, at);
}

/**
 * Call the program's function `name` of `module`; undefined if it has none. The result is undefined if that is None.
 * `receiver`: the instance whose method it is.
 */
function callOwn(
  body: PythonBody,
  module: PythonModule,
  name: string,
  at: ExpressionOf<"call">,
  receiver?: PythonValue,
): { readonly result: PythonValue | undefined } | undefined {
  const definition = module.definition(name);
  if (definition?.kind !== "function") return undefined;
  const given = receiver && !definition.isStatic ? [receiver] : [];
  if (!module.isUntyped(name)) {
    const callee = module.function(name)!;
    return { result: body.call(callee, [...given, ...argumentsOf(body, at, name, callee, given.length)], at) };
  }
  const parameters = definition.parameters.slice(given.length);
  const values = boundArguments(name, parameters, at, (value, index) => {
    const parameter = parameters[index]!;
    const { annotation } = parameter;
    // `None` has one type for all calls, else each of these would get a version.
    if (!annotation) return lowerExpression(body, value, expectedFor(body, value, undefined, parameter));
    return lowerAs(body, value, module.typeOf(annotation), `the argument '${parameter.name}' of ${name}()`);
  });
  const args = [...given, ...values];
  // Code behind the call needs an object that only the version for objects can give.
  const callee = body.objects?.knowledge.reasonFor(at)
    ? module.function(name)!
    : module.version(
        name,
        args.map(({ type }) => type),
      );
  const taken = args.map((arg, index) => (callee.parameters[index] === OBJECT ? boxed(body, arg, at) : arg));
  return { result: body.call(callee, taken, at) };
}

/** The arguments of the call `at` of `callee`, whose first `given` parameters get their values elsewhere. */
function argumentsOf(
  body: PythonBody,
  at: ExpressionOf<"call">,
  name: string,
  { definition, parameters }: PythonFunction,
  given = 0,
): readonly PythonValue[] {
  const wanted = definition.parameters.slice(given);
  return boundArguments(name, wanted, at, (value, index) => {
    const type = parameters[given + index]!;
    const parameter = wanted[index]!;
    // An `__init__` without types: any other function has versions for them.
    if (!parameter.annotation)
      return placed(body, lowerExpression(body, value, expectedFor(body, value, type)), type, parameter);
    return lowerAs(body, value, type, `the argument '${parameter.name}' of ${name}()`, !!definition.foreign);
  });
}

function lowerAttributeCall(
  body: PythonBody,
  at: ExpressionOf<"call">,
  callee: ExpressionOf<"attribute">,
  expected: ValueType | undefined,
): PythonValue | undefined {
  const { object, name } = callee;
  const generic = functionOfLibrary(body, callee);
  if (generic) return callLibrary(body, generic, at, expected);
  if (
    object.kind === "name" &&
    !body.isVariable(object.name) &&
    body.module.definition(object.name)?.kind === "function"
  ) {
    const own = callOwn(body, body.module, methodName(object.name, name), at);
    if (own) return own.result;
  }
  const named = staticMethod(body, callee);
  if (named) return callOwn(body, named.module, named.name, at)!.result;
  if (object.kind === "str" && name === "format") return callFormat(body, object.value, at);
  const given = lowerExpression(body, object);
  if (given.type === OBJECT) return callMethod(body, given, name, objectArguments(body, name, at), at);
  const hasOwn = isInstance(given.type) && given.type.hasMethod(name);
  const receiver = isAny(given.type)
    ? withMethod(body, given, name, at)
    : hasOwn
      ? given
      : required(body, given, "_no_attribute", name);
  if (isDictValue(receiver)) return callDictMethod(body, object, receiver, name, at);
  if (isSetValue(receiver)) return callSetMethod(body, receiver, name, at);
  if (isDequeValue(receiver)) return callDequeMethod(body, receiver, name, at);
  if (receiver.type === "str") return callTextMethod(body, object, receiver, name, at);
  if (isListValue(receiver)) return callListMethod(body, object, receiver, name, at);
  if (isAnyTuple(receiver.type)) return callTupleMethod(body, object, receiver, name, at);
  if (!isInstanceValue(receiver)) return refuse(`the method '${name}' of ${receiver.type} is not supported`, at);
  const { type } = receiver;
  return callOwn(body, type.module, methodName(`${type}`, name), at, receiverOf(body, receiver, name, at))!.result;
}

export const LOWERING: Lowering = {
  value: lowerExpression,
  valueAs: lowerAs,
  partOf: lowerPart,
  call: callInstance,
  callFunction: lowerCall,
  condition: lowerCondition,
};
