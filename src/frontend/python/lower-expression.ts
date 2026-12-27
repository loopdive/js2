// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions as IR. */
import { irBool } from "../../ir/numeric/boolean-brand.js";
import { combined } from "./bits.js";
import type { PythonBody, PythonValue } from "./body.js";
import { builtin, LIBRARY, type LibraryModule, print } from "./builtins.js";
import { isInstance } from "./classes.js";
import { callListMethod, indexed, joined, newList, truth } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { construct, forTypeScript, isInstanceValue, isSame, methodOf, none, readField } from "./instances.js";
import type { PythonFunction } from "./module.js";
import {
  calculated,
  compared,
  floatConstant,
  intConstant,
  isNumberComparison,
  MAX_INT,
  negated,
  numberOf,
} from "./numbers.js";
import { runtimeCall } from "./runtime-calls.js";
import {
  isBitOperator,
  type ArithmeticOperator,
  type ComparisonOperator,
  type Expression,
  type ExpressionOf,
  type Node,
} from "./syntax.js";
import { textOf } from "./texts.js";
import { irTypeOf, isList, isNumeric, listOf, type ValueType } from "./types.js";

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

const LOWER: { readonly [K in Expression["kind"]]: Lower<K> } = {
  tuple: unsupported("tuples are"),
  set: unsupported("sets are"),
  dict: unsupported("dictionaries are"),
  ellipsis: unsupported("'...' is"),
  starred: unsupported("'*' in front of a value is"),
  slice: unsupported("slices are"),
  comprehension: unsupported("comprehensions are"),
  lambda: unsupported("lambda is"),
  formatted: unsupported("a format in an f-string is"),
  int: (body, at) =>
    at.value <= MAX_INT ? intConstant(body, at.value) : refuse("an integer beyond 2**53 - 1 is not supported", at),
  float: (body, { value }) => ({
    type: "float",
    id: floatConstant(body, value),
  }),
  bool: (body, { value }) => ({
    type: "bool",
    id: body.builder.emitConst({ kind: "bool", value }, irBool()),
  }),
  none: (body, at, expected) =>
    expected && isInstance(expected)
      ? none(body, expected)
      : refuse("None is only supported where an instance of a class is expected: name: 'C | None' = None", at),
  str: (body, at) => {
    // The runtime's strings are UTF-16: only without surrogates does one element stand for one character.
    if (/[\ud800-\udfff]/.test(at.value)) refuse("characters beyond U+FFFF are not supported", at);
    return { type: "str", id: body.builder.emitStringConst(at.value) };
  },
  name: (body, at) =>
    at.name === "__name__" && !body.isVariable(at.name)
      ? { type: "str", id: body.builder.emitStringConst(body.module.moduleName) }
      : body.read(at.name, at),
  list: (body, at, expected) => {
    if (at.elements.length > MAX_ELEMENTS) refuse(`a list of more than ${MAX_ELEMENTS} elements is not supported`, at);
    let element = expected && isList(expected) ? expected.element : undefined;
    const values = at.elements.map((each) => {
      const value = lowerExpression(body, each, element);
      element ??= value.type;
      if (value.type !== element) refuse("the elements of a list have to be of one type", each);
      return value;
    });
    if (!element) return refuse("an empty list needs a type: name: list[int] = []", at);
    return newList(body, listOf(element) ?? refuse(`a list of ${element} is not supported`, at), values);
  },
  format: (body, { parts }) =>
    joined(
      body,
      parts.map((part) => textOf(body, lowerExpression(body, part), part)),
    ),
  plus: unsupported("'+' in front of a value is"),
  invert: (body, at) => {
    const value = lowerExpression(body, at.operand);
    if (value.type !== "int" && value.type !== "bool") refuse(`'~' of a ${value.type} is not supported`, at);
    return calculated(body, "-", [intConstant(body, -1), value], at);
  },
  negate: (body, { operand }) => {
    const value = lowerExpression(body, operand);
    if (!isNumeric(value.type)) refuse(`'-' of a ${value.type} is not supported`, operand);
    return negated(body, numberOf(body, value));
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
      const result = comparison(body, at.operators[index]!, left, right, at);
      if (index + 1 === at.operators.length) return result;
      return body.choose(
        "bool",
        result.id,
        () => next(right, index + 1).id,
        () => result.id,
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
    return readField(body, own?.self ?? lowerExpression(body, at.object), at.name, at);
  },
  index: (body, at) => indexed(body, lowerExpression(body, at.object), lowerExpression(body, at.index), at),
  call: (body, at) => lowerCall(body, at) ?? refuse("this call returns None, which is no value here", at),
};

/** `expected`: the type the context asks for, which only an empty list and None need. */
export function lowerExpression(body: PythonBody, expression: Expression, expected?: ValueType): PythonValue {
  return (LOWER[expression.kind] as Lower<Expression["kind"]>)(body, expression, expected);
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
  const value = isForeign ? forTypeScript(given, type) : given;
  if (value.type !== type) refuse(`${what} has to be of type ${type}, not ${value.type}`, expression);
  return value;
}

/** `left operator right` for values of any type. */
export function operated(
  body: PythonBody,
  operator: ArithmeticOperator,
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): PythonValue {
  if (isNumeric(left.type) && isNumeric(right.type)) {
    if (!isBitOperator(operator)) return calculated(body, operator, [left, right], at);
    if (left.type !== "float" && right.type !== "float") return combined(body, operator, left, right);
  }
  if (operator === "+" && left.type === "str" && right.type === "str") return joined(body, [left.id, right.id]);
  if (operator === "*" && isList(left.type) && right.type === "int")
    return body.callListPrelude("_repeated", { ...left, type: left.type }, right);
  return refuse(`'${operator}' between ${left.type} and ${right.type} is not supported`, at);
}

function comparison(
  body: PythonBody,
  operator: ComparisonOperator,
  left: PythonValue,
  right: PythonValue,
  at: Expression,
): PythonValue {
  const { builder } = body;
  if (isNumberComparison(operator) && isNumeric(left.type) && isNumeric(right.type))
    return compared(body, operator, left, right);
  if (operator === "in" || operator === "not in") refuse(`the operator '${operator}' is not supported`, at);
  const isEquality = operator === "==" || operator === "!=";
  const isNegated = operator === "!=" || operator === "is not";
  if (isEquality && left.type === "str" && right.type === "str")
    return { type: "bool", id: builder.emitStringEq(left.id, right.id, isNegated) };
  if ((isEquality || !isNumberComparison(operator)) && isInstanceValue(left) && left.type === right.type) {
    // Without __eq__, two instances are equal if they are the same.
    const same = isSame(body, left, { ...right, type: left.type });
    return { type: "bool", id: isNegated ? builder.emitUnary("i32.eqz", same, irBool()) : same };
  }
  return refuse(`'${operator}' between ${left.type} and ${right.type} is not supported`, at);
}

/** One of two values of the same type. */
function chosen(
  body: PythonBody,
  at: Expression,
  condition: PythonValue["id"],
  whenTrue: () => PythonValue,
  whenFalse: (type: ValueType) => PythonValue,
): PythonValue {
  const { builder } = body;
  const arm = (lower: () => PythonValue): Arm => {
    let value!: PythonValue;
    const instructions = builder.collectBodyInstrs(() => {
      value = lower();
    });
    return { value, instructions };
  };
  const then = arm(whenTrue);
  const otherwise = arm(() => whenFalse(then.value.type));
  const { type } = then.value;
  if (type !== otherwise.value.type) refuse("both values have to be of one type", at);
  const id = builder.emitIfElse({
    cond: condition,
    then: then.instructions,
    thenValue: then.value.id,
    else: otherwise.instructions,
    elseValue: otherwise.value.id,
    resultType: irTypeOf(type),
  });
  return { type, id };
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
  const keywords = new Map(
    at.keywords.map(({ name, value }) => [name ?? refuse("'**' in a call is not supported", value), value]),
  );
  const isPrint = callee.kind === "name" && callee.name === "print" && !isOwnName(body, "print");
  if (keywords.size && !isPrint) refuse("keyword arguments are only supported for print", at);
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
  const args = at.args.map((arg) => lowerExpression(body, arg));
  if (isPrint) {
    print(body, args, new Map([...keywords].map(([key, value]) => [key, lowerExpression(body, value)])), at);
    return undefined;
  }
  const call = builtin(name);
  if (call) return call(body, args, at);
  return runtimeCall(body, name, args) ?? refuse(`the function '${name}' is not defined or not supported`, at);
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
  if (libraryFunction) return libraryFunction(body, args(), at);
  const receiver = lowerExpression(body, object);
  if (!isInstanceValue(receiver))
    return callListMethod(body, receiver, name, args(isList(receiver.type) ? receiver.type.element : undefined), at);
  const { instance, method } = methodOf(body, receiver, name, at);
  return body.call(method, [instance, ...argumentsOf(body, at, name, method, 1)], at);
}
