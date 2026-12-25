// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions as IR. */
import { irBool } from "../../ir/numeric/boolean-brand.js";
import type { PythonBody, PythonValue } from "./body.js";
import { builtin, LIBRARY, print } from "./builtins.js";
import { callMethod, indexed, joined, newList, textOf, truth } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { calculated, compared, floatConstant, intConstant, MAX_INT, negated, numberOf } from "./numbers.js";
import { runtimeCall } from "./runtime-calls.js";
import type { ArithmeticOperator, Expression, ExpressionOf } from "./syntax.js";
import { elementOf, irTypeOf, isList, isNumeric, type ValueType } from "./types.js";

type Lower<K extends Expression["kind"]> = (
  body: PythonBody,
  expression: ExpressionOf<K>,
  expected?: ValueType,
) => PythonValue;

/** What engines let one instruction take off the stack. */
const MAX_ELEMENTS = 10_000;

const LOWER: { readonly [K in Expression["kind"]]: Lower<K> } = {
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
  none: (_body, at) => refuse("None is only supported as the result of a function without one", at),
  str: (body, at) => {
    // The runtime's strings are UTF-16: only without surrogates does one element stand for one character.
    if (/[\ud800-\udfff]/.test(at.value)) refuse("characters beyond U+FFFF are not supported", at);
    return { type: "str", id: body.builder.emitStringConst(at.value) };
  },
  name: (body, at) =>
    at.name === "__name__" && !body.isVariable(at.name)
      ? { type: "str", id: body.builder.emitStringConst("__main__") }
      : body.read(at.name, at),
  list: (body, at, expected) => {
    const values = at.elements.map((element) => lowerExpression(body, element));
    const type = values[0]?.type ?? (expected && isList(expected) ? elementOf(expected) : undefined);
    if (type !== "int" && type !== "float")
      return refuse(
        type ? `a list of ${type} is not supported` : "an empty list needs a type: name: list[int] = []",
        at,
      );
    if (values.some((value) => value.type !== type)) refuse("the elements of a list have to be of one type", at);
    if (values.length > MAX_ELEMENTS) refuse(`a list of more than ${MAX_ELEMENTS} elements is not supported`, at);
    return newList(body, type, values);
  },
  format: (body, { parts }) =>
    joined(
      body,
      parts.map((part) => textOf(body, lowerExpression(body, part))),
    ),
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
      const right = lowerExpression(body, at.operands[index + 1]!);
      const result = compared(body, at.operators[index]!, left, right, at);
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
      () => lowerExpression(body, at.whenFalse, expected),
    ),
  attribute: (_body, at) => refuse(`the attribute '${at.name}' is not supported here`, at),
  index: (body, at) => indexed(body, lowerExpression(body, at.object), lowerExpression(body, at.index), at),
  call: (body, at) => lowerCall(body, at) ?? refuse("this call returns None, which is no value here", at),
};

/** `expected`: the type the context asks for, which only an empty list needs. */
export function lowerExpression(body: PythonBody, expression: Expression, expected?: ValueType): PythonValue {
  return (LOWER[expression.kind] as Lower<Expression["kind"]>)(body, expression, expected);
}

/** The value of `expression`, which has to be of the type `type`. */
export function lowerAs(body: PythonBody, expression: Expression, type: ValueType, what: string): PythonValue {
  const value = lowerExpression(body, expression, type);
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
  if (isNumeric(left.type) && isNumeric(right.type)) return calculated(body, operator, [left, right], at);
  if (operator === "+" && left.type === "str" && right.type === "str") return joined(body, [left.id, right.id]);
  if (operator === "*" && isList(left.type) && right.type === "int")
    return body.callPrelude(`_repeated_${elementOf(left.type)}s`, left, right);
  return refuse(`'${operator}' between ${left.type} and ${right.type} is not supported`, at);
}

/** One of two values of the same type. */
function chosen(
  body: PythonBody,
  at: Expression,
  condition: PythonValue["id"],
  whenTrue: () => PythonValue,
  whenFalse: () => PythonValue,
): PythonValue {
  const { builder } = body;
  const [then, otherwise] = [whenTrue, whenFalse].map((lower) => {
    let value!: PythonValue;
    const instructions = builder.collectBodyInstrs(() => {
      value = lower();
    });
    return { value, instructions };
  }) as [Arm, Arm];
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
  const right = (): PythonValue => lowerExpression(body, at.right);
  const condition = truth(body, left);
  return at.kind === "and"
    ? chosen(body, at, condition, right, () => left)
    : chosen(body, at, condition, () => left, right);
}

/** Undefined: the call returns None. */
export function lowerCall(body: PythonBody, at: ExpressionOf<"call">): PythonValue | undefined {
  const { callee } = at;
  const keywords = new Map(at.keywords.map(({ name, value }) => [name, value]));
  const isPrint = callee.kind === "name" && callee.name === "print" && !isOwnName(body, "print");
  if (keywords.size && !isPrint) refuse("keyword arguments are only supported for print", at);
  if (callee.kind === "attribute") return lowerAttributeCall(body, at, callee);
  if (callee.kind !== "name") return refuse("only a function can be called by its name", at);
  const { name } = callee;
  if (body.isVariable(name)) return refuse(`'${name}' is a variable, no function`, at);
  const own = body.module.function(name);
  if (own) {
    if (own.parameters.length !== at.args.length)
      refuse(`${name}() takes ${own.parameters.length} arguments, not ${at.args.length}`, at);
    const args = at.args.map((arg, index) => lowerAs(body, arg, own.parameters[index]!, `the argument of ${name}()`));
    return body.call(own, args, at);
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

/** Whether the program gives `name` a meaning of its own. */
export const isOwnName = (body: PythonBody, name: string): boolean =>
  body.isVariable(name) || body.module.function(name) !== undefined;

function lowerAttributeCall(
  body: PythonBody,
  at: ExpressionOf<"call">,
  { object, name }: ExpressionOf<"attribute">,
): PythonValue | undefined {
  if (object.kind === "name" && body.module.imports.has(object.name) && !isOwnName(body, object.name)) {
    body.useOfModule(object.name, object);
    const library = LIBRARY[object.name]!;
    if (!Object.hasOwn(library, name)) refuse(`${object.name}.${name} is not supported`, at);
    return library[name]!(
      body,
      at.args.map((arg) => lowerExpression(body, arg)),
      at,
    );
  }
  const receiver = lowerExpression(body, object);
  return callMethod(
    body,
    receiver,
    name,
    at.args.map((arg) => lowerExpression(body, arg)),
    at,
  );
}
