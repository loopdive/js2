// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions as IR. */
import { irBool } from "../../ir/numeric/boolean-brand.js";
import type { PythonBody, PythonValue } from "./body.js";
import { builtin, LIBRARY, type LibraryModule, print } from "./builtins.js";
import { isInstance } from "./classes.js";
import { callListMethod, indexed, isListMethod, joined, newList, truth } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { construct, forTypeScript, isInstanceValue, isSame, methodOf, none, readField } from "./instances.js";
import type { PythonFunction } from "./module.js";
import {
  calculated,
  compared,
  floatConstant,
  intConstant,
  isCalculable,
  isNumberComparison,
  isNumberOperator,
  MAX_INT,
  negated,
  numberOf,
} from "./numbers.js";
import { boxed, numberOfObject, requireIdentity, unboxed } from "./objects/conversions.js";
import {
  type Display,
  type LowerObject,
  lowerDict,
  lowerFormatted,
  lowerObjectList,
  lowerSet,
  lowerSlice,
  lowerTuple,
} from "./objects/displays.js";
import { TRANSLATE_AGAIN } from "./objects/knowledge.js";
import { isBuiltin, typeNamed } from "./objects/names.js";
import {
  arithmetic,
  attribute,
  type CallArguments,
  callBuiltin,
  callMethod,
  comparison,
  negative,
  requireRoom,
  text,
} from "./objects/operations.js";
import { runtimeCall } from "./runtime-calls.js";
import type { ArithmeticOperator, ComparisonOperator, Expression, ExpressionOf, Node } from "./syntax.js";
import { textOf } from "./texts.js";
import { irTypeOf, isList, isNumeric, listOf, OBJECT, type ValueType } from "./types.js";

type Lower<K extends Expression["kind"]> = (
  body: PythonBody,
  expression: ExpressionOf<K>,
  expected?: ValueType,
) => PythonValue;

/** What engines let one instruction take off the stack. */
const MAX_ELEMENTS = 10_000;

const unsupported =
  (what: string) =>
  (_: PythonBody, at: Node): never =>
    refuse(`${what} not supported`, at);

const loweringObjects =
  (body: PythonBody): LowerObject =>
  (expression) =>
    lowerAs(body, expression, OBJECT, "the value");

const withObjects =
  <K extends Expression["kind"]>(what: string, lower: Display<K>): Lower<K> =>
  (body, at) =>
    body.objects ? lower(body, at, loweringObjects(body)) : refuse(`${what} not supported`, at);

const LOWER: { readonly [K in Expression["kind"]]: Lower<K> } = {
  tuple: withObjects("tuples are", lowerTuple),
  set: withObjects("sets are", lowerSet),
  dict: withObjects("dictionaries are", lowerDict),
  ellipsis: unsupported("'...' is"),
  starred: unsupported("'*' in front of a value is"),
  slice: withObjects("slices are", lowerSlice),
  comprehension: unsupported("comprehensions are"),
  lambda: unsupported("lambda is"),
  formatted: withObjects("a format in an f-string is", lowerFormatted),
  int: (body, at) =>
    at.value <= MAX_INT ? intConstant(body, at.value) : refuse("an integer beyond 2**53 - 1 is not supported", at),
  float: (body, { value }) => ({
    type: "float",
    id: floatConstant(body, value),
    literal: value,
  }),
  bool: (body, { value }) => ({
    type: "bool",
    id: body.builder.emitConst({ kind: "bool", value }, irBool()),
  }),
  none: (body, at, expected) => {
    if (expected && isInstance(expected)) return none(body, expected);
    return (
      body.objects?.none(body) ??
      refuse("None is only supported where an instance of a class is expected: name: 'C | None' = None", at)
    );
  },
  str: (body, at) => {
    // The runtime's strings are UTF-16: only without surrogates does one element stand for one character.
    if (/[\ud800-\udfff]/.test(at.value))
      return body.objects?.text(body, at.value) ?? refuse("characters beyond U+FFFF are not supported", at);
    return { type: "str", id: body.builder.emitStringConst(at.value), literal: at.value };
  },
  name: (body, at) => {
    if (isOwnName(body, at.name)) return body.read(at.name, at);
    if (at.name === "__name__") return { type: "str", id: body.builder.emitStringConst(body.module.moduleName) };
    return typeNamed(body, at.name) ?? body.read(at.name, at);
  },
  list: (body, at, expected) => {
    if (at.elements.length > MAX_ELEMENTS) refuse(`a list of more than ${MAX_ELEMENTS} elements is not supported`, at);
    if (expected === OBJECT || body.objects?.knowledge.wantsObject(at))
      return lowerObjectList(body, at, loweringObjects(body));
    let element = expected && isList(expected) ? expected.element : undefined;
    const values: PythonValue[] = [];
    for (const each of at.elements) {
      const value = lowerExpression(body, each, element);
      element ??= value.type;
      if (value.type !== element) return asObject(body, at, "the elements of a list have to be of one type", each);
      values.push(value);
    }
    if (!element) return asObject(body, at, "an empty list needs a type: name: list[int] = []");
    const type = listOf(element);
    return type ? newList(body, type, values) : asObject(body, at, `a list of ${element} is not supported`);
  },
  format: (body, at) => {
    const texts = at.parts.map((part): PythonValue => {
      const value = lowerExpression(body, part);
      if (value.type === OBJECT) return text(body, value, false);
      return { type: "str", id: textOf(body, value, part), literal: value.type === "str" ? value.literal : undefined };
    });
    if (texts.some(({ type }) => type === OBJECT))
      return texts
        .map((each) => boxed(body, each, at))
        .reduce((left, right) => arithmetic(body, "+", left, right, false));
    return texts.length === 1
      ? texts[0]!
      : joined(
          body,
          texts.map(({ id }) => id),
        );
  },
  plus: unsupported("'+' in front of a value is"),
  invert: unsupported("'~' is"),
  negate: (body, { operand }) => {
    const value = lowerExpression(body, operand);
    if (isNumeric(value.type)) return negated(body, numberOf(body, value));
    return body.objects
      ? negative(body, boxed(body, value, operand))
      : refuse(`'-' of a ${value.type} is not supported`, operand);
  },
  not: (body, { operand }) => ({
    type: "bool",
    id: body.builder.emitUnary("i32.eqz", truth(body, lowerExpression(body, operand)), irBool()),
  }),
  arithmetic: (body, at) =>
    operated(body, at.operator, lowerExpression(body, at.left), lowerExpression(body, at.right), at),
  and: (body, at) => shortCircuit(body, at),
  or: (body, at) => shortCircuit(body, at),
  comparison: (body, at) => {
    const next = (left: PythonValue, index: number): PythonValue => {
      const right = lowerExpression(body, at.operands[index + 1]!, left.type);
      const result = compare(body, at.operators[index]!, left, right, at);
      if (index + 1 === at.operators.length) return result;
      return chosen(
        body,
        at,
        truth(body, result),
        () => next(right, index + 1),
        () => result,
      );
    };
    return next(lowerExpression(body, at.operands[0]!), 0);
  },
  conditional: (body, at, expected) =>
    chosen(
      body,
      at,
      truth(body, lowerExpression(body, at.condition)),
      () => lowerExpression(body, at.whenTrue, expected),
      (type) => lowerExpression(body, at.whenFalse, type),
    ),
  attribute: (body, at) => {
    const constant = memberOfLibrary(body, at, ({ constants }) => constants);
    if (constant !== undefined) return { type: "float", id: floatConstant(body, constant) };
    const own = body.unfinished(at.object);
    if (own) body.checkBound(own.initialization.keyOf(at.name), at);
    const object = own?.self ?? lowerExpression(body, at.object);
    return object.type === OBJECT ? attribute(body, object, at.name, at) : readField(body, object, at.name, at);
  },
  index: (body, at) => indexed(body, lowerExpression(body, at.object), lowerExpression(body, at.index), at),
  call: (body, at) => lowerCall(body, at) ?? refuse("this call returns None, which is no value here", at),
};

/** `expected`: the type the context asks for, which only a list and None need. */
export function lowerExpression(body: PythonBody, expression: Expression, expected?: ValueType): PythonValue {
  const value = (LOWER[expression.kind] as Lower<Expression["kind"]>)(body, expression, expected);
  return body.objects ? { ...value, source: expression } : value;
}

/** Translate `at`, whose value has no type that is supported, as an object, or refuse it with `reason`. */
function asObject(body: PythonBody, at: Expression, reason: string, reasonAt: Node = at): never {
  if (body.objects?.knowledge.addExpression(at)) throw TRANSLATE_AGAIN;
  return refuse(reason, reasonAt);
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
  const given = lowerExpression(body, expression, type);
  if (type === OBJECT) return boxed(body, given, expression);
  if (given.type === OBJECT) return unboxed(body, given, type, expression);
  const value = isForeign ? forTypeScript(given, type) : given;
  if (value.type !== type) refuse(`${what} has to be of type ${type}, not ${value.type}`, expression);
  return value;
}

/** `left operator right` for values of any type. `inPlace`: a list on the left changes. */
export function operated(
  body: PythonBody,
  operator: ArithmeticOperator,
  left: PythonValue,
  right: PythonValue,
  at: Expression,
  inPlace = false,
): PythonValue {
  const { objects } = body;
  if (
    isNumberOperator(operator) &&
    isNumeric(left.type) &&
    isNumeric(right.type) &&
    (!objects || isCalculable(operator, left, right, body.isUntyped))
  )
    return calculated(body, operator, [left, right], at);
  if (operator === "+" && left.type === "str" && right.type === "str") return joined(body, [left.id, right.id]);
  const isRepeated = operator === "*" && isList(left.type) && right.type === "int";
  if (isRepeated && !inPlace && !objects?.knowledge.wantsObject(at))
    return body.callListPrelude("_repeated", { ...left, type: left.type }, right);
  if (objects && isNumberOperator(operator) && operator !== "@")
    return arithmetic(body, operator, boxed(body, left, at), boxed(body, right, at), inPlace);
  return refuse(`'${operator}' between ${left.type} and ${right.type} is not supported`, at);
}

function compare(
  body: PythonBody,
  operator: ComparisonOperator,
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): PythonValue {
  const { builder } = body;
  if (isNumberComparison(operator) && isNumeric(left.type) && isNumeric(right.type))
    return compared(body, operator, left, right);
  const isEquality = operator === "==" || operator === "!=";
  const isNegated = operator === "!=" || operator === "is not";
  if (isEquality && left.type === "str" && right.type === "str")
    return { type: "bool", id: builder.emitStringEq(left.id, right.id, isNegated) };
  if ((isEquality || !isNumberComparison(operator)) && isInstanceValue(left) && left.type === right.type) {
    // Without __eq__, two instances are equal if they are the same.
    const same = isSame(body, left, { ...right, type: left.type });
    return { type: "bool", id: isNegated ? builder.emitUnary("i32.eqz", same, irBool()) : same };
  }
  if (operator === "is" || operator === "is not") requireIdentity([left, right], at);
  if (body.objects) return comparison(body, operator, boxed(body, left, at), boxed(body, right, at));
  if (operator === "in" || operator === "not in") refuse(`the operator '${operator}' is not supported`, at);
  return refuse(`'${operator}' between ${left.type} and ${right.type} is not supported`, at);
}

/** One of two values of the same type, or of two objects. */
function chosen(
  body: PythonBody,
  at: Expression,
  condition: PythonValue["id"],
  whenTrue: () => PythonValue,
  whenFalse: (type: ValueType) => PythonValue,
): PythonValue {
  const { builder, objects, ownership } = body;
  const wantsObject = objects?.knowledge.wantsObject(at);
  const arm = (lower: () => PythonValue): Arm => {
    let value!: PythonValue;
    const instructions = builder.collectBodyInstrs(() => {
      value = ownership.within(() => (wantsObject ? boxed(body, lower(), at) : lower()));
    });
    return { value, instructions };
  };
  const then = arm(whenTrue);
  const otherwise = arm(() => whenFalse(then.value.type));
  const { type } = then.value;
  if (type !== otherwise.value.type) asObject(body, at, "both values have to be of one type");
  const id = builder.emitIfElse({
    cond: condition,
    then: then.instructions,
    thenValue: then.value.id,
    else: otherwise.instructions,
    elseValue: otherwise.value.id,
    resultType: irTypeOf(type),
  });
  return type === OBJECT ? ownership.own(id) : { type, id };
}

interface Arm {
  readonly value: PythonValue;
  readonly instructions: ReturnType<PythonBody["builder"]["collectBodyInstrs"]>;
}

function shortCircuit(body: PythonBody, at: ExpressionOf<"and" | "or">): PythonValue {
  const left = lowerExpression(body, at.left);
  const right = (): PythonValue => lowerExpression(body, at.right, left.type);
  const condition = truth(body, left);
  return at.kind === "and"
    ? chosen(body, at, condition, right, () => left)
    : chosen(body, at, condition, () => left, right);
}

/** Undefined: the call returns None. */
export function lowerCall(body: PythonBody, at: ExpressionOf<"call">): PythonValue | undefined {
  const { callee } = at;
  if (callee.kind === "attribute") return lowerAttributeCall(body, at, callee);
  if (callee.kind !== "name") return refuse("only a function can be called by its name", at);
  const { name } = callee;
  if (body.isVariable(name)) return refuse(`'${name}' is a variable, no function`, at);
  const own = body.module.function(name);
  if (own) return body.call(own, argumentsOf(body, at, name, own), at);
  const type = body.module.class(name);
  if (type) {
    const initializer = type.method("__init__");
    if (!initializer && !type.isForeign && at.args.length) refuse(`${name}() takes no arguments`, at);
    return construct(body, type, initializer ? argumentsOf(body, at, name, initializer, 1) : [], at);
  }
  return lowerBuiltinCall(body, at, name);
}

function lowerBuiltinCall(body: PythonBody, at: ExpressionOf<"call">, name: string): PythonValue | undefined {
  const args = at.args.map((arg) => lowerExpression(body, arg));
  if (name === "print") {
    print(body, args, new Map(keywordsOf(body, at).map(({ name: key, value }) => [key, value])), at);
    return undefined;
  }
  const call = builtin(name);
  if (call && !at.keywords.length && (!body.objects || call.takes(args, body.isUntyped)))
    return call.lower(body, args, at);
  if (body.objects && isBuiltin(body, name)) return callBuiltin(body, name, objectArguments(body, at, args));
  requireNoKeywords(at);
  const runtime = runtimeCall(body, name) ?? refuse(`the function '${name}' is not defined or not supported`, at);
  return runtime(
    body,
    args.map(({ id }) => id),
  );
}

function keywordsOf(body: PythonBody, at: ExpressionOf<"call">): CallArguments["named"] {
  return at.keywords.map(({ name, value }) => ({
    name: name ?? refuse("'**' in a call is not supported", value),
    value: lowerExpression(body, value),
  }));
}

function requireNoKeywords({ keywords: [first] }: ExpressionOf<"call">): void {
  if (first) refuse("keyword arguments are only supported for print", first.value);
}

/** What a function of CPython gets in the call `at`, whose positional arguments are `args`. */
function objectArguments(body: PythonBody, at: ExpressionOf<"call">, args: readonly PythonValue[]): CallArguments {
  requireRoom(body, [...at.args, ...at.keywords.map(({ value }) => value)], "arguments");
  const boxedAt = (value: PythonValue): PythonValue => boxed(body, value, at);
  const named = keywordsOf(body, at).map(({ name, value }) => ({ name, value: boxedAt(value) }));
  return { values: args.map(boxedAt), named };
}

/** The arguments of the call `at` of `callee`, whose first `given` parameters get their values elsewhere. */
function argumentsOf(
  body: PythonBody,
  at: ExpressionOf<"call">,
  name: string,
  { definition, parameters }: PythonFunction,
  given = 0,
): readonly PythonValue[] {
  requireNoKeywords(at);
  const wanted = definition.parameters.slice(given);
  if (at.args.length > wanted.length) refuse(`${name}() takes ${wanted.length} arguments, not ${at.args.length}`, at);
  return wanted.map(({ name: parameter, standard }, index) => {
    const arg = at.args[index] ?? standard ?? refuse(`${name}() needs a value for '${parameter}'`, at);
    return lowerAs(
      body,
      arg,
      parameters[given + index]!,
      `the argument '${parameter}' of ${name}()`,
      !!definition.foreign,
    );
  });
}

/** Whether the program gives `name` a meaning of its own. */
export const isOwnName = (body: PythonBody, name: string): boolean =>
  body.isVariable(name) || body.module.function(name) !== undefined || body.module.class(name) !== undefined;

/** What `math.name` stands for in `membersOf` that module; undefined where the object is no module of the library. */
function memberOfLibrary<Member>(
  body: PythonBody,
  { object, name, position }: ExpressionOf<"attribute">,
  membersOf: (library: LibraryModule) => Readonly<Record<string, Member>>,
): Member | undefined {
  if (object.kind !== "name" || !body.module.imports.has(object.name) || isOwnName(body, object.name)) return undefined;
  body.useOfModule(object.name, object);
  const members = membersOf(LIBRARY[object.name]!);
  return Object.hasOwn(members, name) ? members[name] : refuse(`${object.name}.${name} is not supported`, { position });
}

function lowerAttributeCall(
  body: PythonBody,
  at: ExpressionOf<"call">,
  callee: ExpressionOf<"attribute">,
): PythonValue | undefined {
  const { object, name } = callee;
  const args = (expected?: ValueType): PythonValue[] => at.args.map((arg) => lowerExpression(body, arg, expected));
  const libraryFunction = memberOfLibrary(body, callee, ({ functions }) => functions);
  if (libraryFunction) {
    requireNoKeywords(at);
    const numbers = args().map((arg) => (arg.type === OBJECT ? numberOfObject(body, arg) : arg));
    return libraryFunction.lower(body, numbers, at);
  }
  const receiver = lowerExpression(body, object);
  if (!isInstanceValue(receiver)) {
    const values = args(isList(receiver.type) ? receiver.type.element : undefined);
    if (body.objects && (at.keywords.length || !isListMethod(receiver, name, values)))
      return callMethod(body, boxed(body, receiver, object), name, objectArguments(body, at, values), at);
    requireNoKeywords(at);
    return callListMethod(body, receiver, name, values, at);
  }
  const { instance, method } = methodOf(body, receiver, name, at);
  return body.call(method, [instance, ...argumentsOf(body, at, name, method, 1)], at);
}
