// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's expressions with objects of CPython, for those that the typed translation does not take. */
import type { PythonBody, PythonValue } from "../body.js";
import { print } from "../builtins.js";
import { isGenerator } from "../comprehensions.js";
import { refuse } from "../diagnostics.js";
import type { Expression, ExpressionOf } from "../syntax.js";
import { OBJECT } from "../types.js";
import { boxed, requireIdentity } from "./conversions.js";
import {
  type LowerObject,
  lowerComprehension,
  lowerDict,
  lowerFormat,
  lowerList,
  lowerSet,
  lowerSlice,
  lowerTuple,
} from "./displays.js";
import { isBuiltin, typeNamed } from "./names.js";
import {
  arithmetic,
  attribute,
  type CallArguments,
  callBuiltin,
  callMethod,
  comparison,
  item,
  requireRoom,
  signed,
} from "./operations.js";

/** What makes a new object out of its parts, whatever types these have. */
const DISPLAYS: { readonly [K in Expression["kind"]]?: LowerObject<K> } = {
  list: lowerList,
  tuple: lowerTuple,
  set: lowerSet,
  dict: lowerDict,
  slice: lowerSlice,
  comprehension: (body, at) =>
    isGenerator(at) ? refuse("a generator of objects is not supported yet", at) : lowerComprehension(body, at),
};

const LOWER: typeof DISPLAYS = {
  ...DISPLAYS,
  format: lowerFormat,
  str: (body, { value }) => body.runtime!.text(body, value),
  negate: (body, { operand }) => signed(body, "Negative", body.value(operand, OBJECT)),
  plus: (body, { operand }) => signed(body, "Positive", body.value(operand, OBJECT)),
  invert: (body, { operand }) => signed(body, "Invert", body.value(operand, OBJECT)),
  arithmetic: (body, at) =>
    arithmetic(body, at.operator, body.value(at.left, OBJECT), body.value(at.right, OBJECT), at),
  comparison: (body, at) => {
    const { operands, operators } = at;
    const next = (left: PythonValue, index: number): PythonValue => {
      const operator = operators[index]!;
      const right = body.value(operands[index + 1]!);
      if (operator === "is" || operator === "is not") requireIdentity([left, right], at);
      const result = comparison(body, operator, boxed(body, left, at), boxed(body, right, at));
      if (index + 1 === operators.length) return result;
      return body.choose(
        "bool",
        result.id,
        () => next(right, index + 1).id,
        () => result.id,
      );
    };
    return next(body.value(operands[0]!), 0);
  },
  attribute: (body, at) => attribute(body, body.value(at.object, OBJECT), at.name, at),
  index: (body, at) => item(body, body.value(at.object, OBJECT), body.value(at.index, OBJECT)),
};

const lowerBy = (table: typeof DISPLAYS, body: PythonBody, at: Expression): PythonValue | undefined =>
  (table[at.kind] as LowerObject<Expression["kind"]> | undefined)?.(body, at);

/** The new object that `at` writes out; undefined for an expression of another kind. */
export const lowerDisplay = (body: PythonBody, at: Expression): PythonValue | undefined => lowerBy(DISPLAYS, body, at);

/** The value of `at` by CPython's operations; undefined if it has none for such an expression. */
export function lowerWithObjects(body: PythonBody, at: Expression): PythonValue | undefined {
  if (at.kind === "name") return body.isOwnName(at.name) ? undefined : typeNamed(body, at.name);
  // What a function without a value gives is None.
  if (at.kind === "call") return callWithObjects(body, at) ?? body.runtime!.none(body);
  return lowerBy(LOWER, body, at);
}

/** The functions that take all values of a generator before any other code runs. */
const TAKING_ALL: ReadonlySet<string> = new Set(
  "all any dict extend frozenset join list max min set sorted sum tuple update".split(" "),
);

/** What a function of CPython gets in the call `at` of `name`. */
export function objectArguments(body: PythonBody, name: string, at: ExpressionOf<"call">): CallArguments {
  requireRoom(body, [...at.args, ...at.keywords.map(({ value }) => value)], "arguments");
  const lower = (value: Expression): PythonValue =>
    TAKING_ALL.has(name) && isGenerator(value) ? lowerComprehension(body, value) : body.value(value, OBJECT);
  return {
    values: at.args.map(lower),
    named: at.keywords.map(({ name: keyword, value }) => ({
      name: keyword ?? refuse("'**' in a call is not supported", value),
      value: lower(value),
    })),
  };
}

/** Call a method or a built-in function of CPython; undefined if it returns nothing. */
export function callWithObjects(body: PythonBody, at: ExpressionOf<"call">): PythonValue | undefined {
  const { callee } = at;
  if (callee.kind === "attribute") {
    const receiver = body.value(callee.object, OBJECT);
    return callMethod(body, receiver, callee.name, objectArguments(body, callee.name, at), at);
  }
  // It has a version for objects.
  if (callee.kind === "name" && body.module.isUntyped(callee.name)) return body.callFunction(at);
  if (callee.kind !== "name" || body.isOwnName(callee.name))
    return refuse("only a function with a name can be called", at);
  const { name } = callee;
  const args = objectArguments(body, name, at);
  if (name === "print") {
    print(body, args.values, new Map(args.named.map((each) => [each.name, each.value])), at);
    return undefined;
  }
  return isBuiltin(body, name)
    ? callBuiltin(body, name, args)
    : refuse(`the function '${name}' is not defined or not supported`, at);
}
