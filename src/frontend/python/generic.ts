// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Functions without types, those of Python's library: every combination of argument types gets a function of its own,
 * whose result has the type that its code returns. An argument that is None or a function is a part of that combination.
 */
import type { IrValueId } from "../../ir/core/nodes.js";
import { boundArguments } from "./arguments.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { decidedTest, typeTest } from "./narrowing.js";
import { builtin } from "./builtins.js";
import { isInstance } from "./classes.js";
import { sliced } from "./containers.js";
import { LambdaCompileError, PythonCompileError, refuse } from "./diagnostics.js";
import { elementOf, isIterator } from "./iterators.js";
import { isOwnCode, ITERABLES_MODULE, TEXTS_MODULE } from "./library.js";
import { isListValue } from "./lists.js";
import { isAnyTuple, tupleFrom } from "./long-tuples.js";
import type { PythonModule } from "./module.js";
import { noteUsedNow } from "./lambda-type.js";
import { constantInteger } from "./numbers.js";
import { adapted, eachArm, isAny, isUnionValue, type UnionValue } from "./unions.js";
import { valuesOf } from "./names.js";
import { anyOfObject } from "./objects/conversions.js";
import { isInteger, shortInteger } from "./objects/integer-values.js";
import { isTuple, newTuple } from "./tuples.js";
import type {
  Expression,
  ExpressionOf,
  FunctionDefinition,
  Node,
  Parameter,
  Statement,
  StatementOf,
} from "./syntax.js";
import { INTEGER, isInt, isList, keyOf, OBJECT, ReferenceType, type ValueType, holdsObjects } from "./types.js";

/** What a parameter always is in the function made for a call. */
export type Constant =
  | { readonly kind: "none" }
  /** What `name` means in `module`: a function or a class of the program, of the library or of Python itself. */
  | { readonly kind: "function"; readonly module: PythonModule; readonly name: string }
  | { readonly kind: "number"; readonly value: number }
  /** An `object()` that stands for a missing value, or `...`; the name says which one. */
  | { readonly kind: "sentinel"; readonly name: string };

export interface GenericFunction {
  readonly module: PythonModule;
  readonly definition: FunctionDefinition;
}

export type Argument = PythonValue | Constant;
export type ArgumentType = ValueType | Constant;

export const isConstant = (type: ArgumentType): type is Constant =>
  typeof type === "object" && !(type instanceof ReferenceType);

const constantName = (constant: Constant): string =>
  constant.kind === "none"
    ? "None"
    : constant.kind === "sentinel"
      ? constant.name
      : constant.kind === "number"
        ? `${constant.value}`
        : `${constant.module.name}.${constant.name}`;

/** The same text for the same function. */
export const argumentKey = (type: ArgumentType): string => (isConstant(type) ? constantName(type) : keyOf(type));

/** The functions that call the function they get only before they return. */
const USING_NOW: Readonly<Record<string, ReadonlySet<string>>> = {
  [ITERABLES_MODULE]: new Set(["_least", "_greatest", "_sort", "sorted"]),
  bisect: new Set(["bisect_left", "bisect_right", "insort_left", "insort_right"]),
  heapq: new Set(["nlargest", "nsmallest"]),
};

/** Undefined: the call returns None. */
export function callGeneric(
  body: PythonBody,
  { module, definition }: GenericFunction,
  at: ExpressionOf<"call">,
  lower: (expression: Expression) => PythonValue,
  /** What the function gets for the argument `value` of the parameter `index`, once all are evaluated. */
  given: (value: PythonValue, index: number) => PythonValue = (value) => value,
): PythonValue | undefined {
  const { name, parameters } = definition;
  // A default that is a name would be looked up in the program.
  if (parameters.some(({ rest, standard }) => rest === "**" || standard?.kind === "name"))
    refuse(`${module.name}.${name}() is not supported`, at);
  const written = boundArguments(name, parameters, withRest(parameters, at), (value, index) => {
    const { rest, annotation, name: parameter } = parameters[index]!;
    if (rest && value.kind === "tuple") return newTuple(body, value.elements.map(lower));
    if (rest && value.kind === "starred") return tupleOf(body, lower(value.value), value);
    if (USING_NOW[module.name]?.has(name)) noteUsedNow(value);
    const arg = argumentOf(body, value, lower);
    const isConstant = annotation?.kind === "name" && annotation.name === "Constant";
    return isConstant ? knownNumber(arg) : arg;
  });
  const args = written.map((arg, index) =>
    "id" in arg ? given(forParameter(body, module, parameters[index]!, arg), index) : arg,
  );
  return callInstance(body, { module, definition }, besideLists(body, parameters, args), at);
}

/** The values of the list or tuple `all`, which the program gives a function with `*` in front. */
function tupleOf(body: PythonBody, all: PythonValue, at: Node): PythonValue {
  if (isListValue(all)) return tupleFrom(sliced(body, all, [], at) as ListValue);
  return isAnyTuple(all.type) ? all : refuse("'*' in a call is only supported in front of a list or a tuple", at);
}

/** The parameters of the library with which its code only counts, where it writes no type. */
const COUNTS: ReadonlySet<string> = new Set(["n", "lo", "hi", "indent", "width", "max_lines", "tabsize"]);

/** `value` as code of the library takes it that declares an `int`, counts with it or takes an `Any`. */
function forParameter(
  body: PythonBody,
  module: PythonModule,
  { name, annotation }: Parameter,
  value: PythonValue,
): PythonValue {
  if (value.type === OBJECT && module.isRewritten) return anyOfObject(body, value);
  return annotation || COUNTS.has(name) ? shortInteger(body, value) : value;
}

/** An integer beside a list goes into that or is compared with what is there, so both have to hold integers of one kind. */
function besideLists(
  body: PythonBody,
  parameters: readonly Parameter[],
  args: readonly Argument[],
): readonly Argument[] {
  const isItem = (arg: Argument, index: number): arg is PythonValue =>
    "id" in arg && isInt(arg.type) && !COUNTS.has(parameters[index]!.name) && !parameters[index]!.annotation;
  const lists = args.flatMap((arg) => ("id" in arg && isList(arg.type) && isInt(arg.type.element) ? arg.type : []));
  if (args.some((arg, index) => isItem(arg, index) && isInteger(arg)))
    for (const list of lists) if (list.element === "int") body.runtime!.knowledge.lengthen(keyOf(list), 0);
  const isLong = lists.some(({ element }) => element === INTEGER);
  return args.map((arg, index) => (isLong && isItem(arg, index) ? adapted(body, arg, INTEGER) : arg));
}

/** `at` with one tuple for `*values`, or None if there are none. */
function withRest(parameters: readonly Parameter[], at: ExpressionOf<"call">): ExpressionOf<"call"> {
  const start = parameters.findIndex(({ rest }) => rest === "*");
  if (start < 0) return at;
  const { position } = at;
  const elements = at.args.slice(start);
  const [first] = elements;
  const all: Expression = first?.kind === "starred" ? first : { kind: "tuple", elements, position };
  const rest: Expression = first ? all : { kind: "none", position };
  return { ...at, args: [...at.args.slice(0, start), rest] };
}

/** Call `generic` with `args`, one for each parameter. */
export function callInstance(
  body: PythonBody,
  generic: GenericFunction,
  args: readonly Argument[],
  at: Node,
): PythonValue | undefined {
  const { module, definition } = generic;
  const { returns } = definition;
  const union = args.find((arg): arg is UnionValue => "id" in arg && isUnionValue(arg) && !isAny(arg.type));
  if (union && returns && returns.kind !== "none" && isOwnCode(module.name)) {
    // Our own code asks for the type of a value, and gets a function for each that this one can have.
    const ofArm = (value: PythonValue): IrValueId =>
      callInstance(
        body,
        generic,
        args.map((arg) => (arg === union ? value : arg)),
        at,
      )!.id;
    return eachArm(body, union, module.typeOf(returns), ofArm);
  }
  const types = args.map((arg) => ("id" in arg ? arg.type : arg));
  const values = args.filter((arg) => "id" in arg);
  if (values.some(({ type }) => holdsObjects(type)))
    refuse(`an object of an unknown type as an argument of ${definition.name}() is not supported yet`, at);
  try {
    return body.call(module.instance(definition, types), values, at);
  } catch (error) {
    if (!(error instanceof PythonCompileError) || error instanceof LambdaCompileError) throw error;
    if (module.origin === "program") throw new LambdaCompileError(error.detail, error.position);
    const names = types.map((type) => (isConstant(type) ? constantName(type) : `${type}`)).join(", ");
    const origin = isOwnCode(module.name) ? "" : ` of the module ${module.name}`;
    return refuse(`${definition.name}(${names})${origin}: ${error.detail}`, at);
  }
}

function argumentOf(body: PythonBody, value: Expression, lower: (expression: Expression) => PythonValue): Argument {
  if (value.kind === "none") return { kind: "none" };
  if (value.kind === "ellipsis") return { kind: "sentinel", name: "..." };
  return (value.kind === "name" ? functionNamed(body, value) : functionInside(body, value)) ?? lower(value);
}

/** The function or another constant that `value` stands for. */
function functionNamed(body: PythonBody, value: ExpressionOf<"name">): Constant | undefined {
  const { name } = value;
  const { module } = body;
  const constant = body.constants.get(name);
  if (constant || body.isVariable(name)) return constant;
  if (module.isOwnFunction(name)) body.useOfCallee({ module, name }, value);
  else if (!builtin(name)) return undefined;
  return { kind: "function", module, name };
}

/** The function that `math.sqrt` or `str.lower` is. */
function functionInside(body: PythonBody, value: Expression): Constant | undefined {
  if (value.kind !== "attribute") return undefined;
  const found = body.libraryNamed(value.object)?.offered(value.name);
  if (found) return { kind: "function", module: found.module, name: found.definition.name };
  if (value.object.kind !== "name" || value.object.name !== "str") return undefined;
  if (body.isVariable("str") || body.module.isOwnFunction("str")) return undefined;
  const module = body.module.library(TEXTS_MODULE)!;
  return module.offered(value.name) && { kind: "function", module, name: value.name };
}

/** The argument `value` of a parameter with the type `Constant`: a constant if it always is the same number. */
function knownNumber(value: Argument): Argument {
  const number = "id" in value ? constantInteger(value) : undefined;
  return number === undefined ? value : { kind: "number", value: number };
}

/** What `name` always is in a function without types, whose statement `name = value` this is; undefined for a variable. */
export function constantOf(body: PythonBody, name: string, value: Expression): Constant | undefined {
  const { owner } = body;
  if (!owner?.constants) return undefined;
  const isSame = (other: Expression): boolean =>
    value.kind === "name" ? other.kind === "name" && other.name === value.name : other === value;
  if (!valuesOf(owner.definition.body, name)?.every(isSame)) return undefined;
  if (value.kind === "name") return functionNamed(body, value);
  if (value.kind !== "call" || value.callee.kind !== "name" || value.callee.name !== "object" || value.args.length)
    return undefined;
  return { kind: "sentinel", name: `${owner.module.name}.${owner.definition.name}.${name}` };
}

/** Whether `statements` surely raise an exception, whose name this is, or surely none (""); undefined: only the run knows. */
export function failureOf(body: PythonBody, statements: readonly Statement[]): string | undefined {
  const [first, more] = statements;
  if (!body.owner?.constants || more || first!.kind !== "assign" || first!.target.kind !== "name") return undefined;
  const { value } = first as StatementOf<"assign">;
  if (value.kind !== "call" || value.callee.kind !== "name" || value.callee.name !== "len") return undefined;
  const [of] = value.args;
  const type = of?.kind === "name" ? body.typeOf(of.name) : undefined;
  if (type === undefined || isInstance(type)) return undefined;
  return isIterator(type) ? "TypeError" : "";
}

/** What `condition` surely is in a function made for a call, by the types alone, such as whether a name is None. */
export function decided(body: PythonBody, condition: Expression): boolean | undefined {
  if (condition.kind === "not") {
    const inner = decided(body, condition.operand);
    return inner === undefined ? undefined : !inner;
  }
  if (condition.kind === "and" || condition.kind === "or") {
    const isAnd = condition.kind === "and";
    const left = decided(body, condition.left);
    if (left === isAnd) return decided(body, condition.right);
    // What is on the left has no effect that is lost if the right side decides alone.
    const canSkip = left === undefined && typeTest(body, condition.left)?.value.kind === "name";
    return canSkip && decided(body, condition.right) === !isAnd ? !isAnd : left;
  }
  if (condition.kind === "call") return decidedByType(body, condition) ?? decidedTest(body, condition);
  if (!body.owner?.constants || condition.kind !== "comparison" || condition.operators.length > 1) return undefined;
  const [operator] = condition.operators;
  const [left, right] = condition.operands;
  if (operator === "==" && right!.kind === "int") {
    const length = lengthOfTuple(body, left!);
    return length === undefined ? undefined : length === right!.value;
  }
  if ((operator !== "is" && operator !== "is not") || left!.kind !== "name") return undefined;
  const isNone = right!.kind === "ellipsis" ? hasDefault(body, left!.name) : body.isNone(left!.name);
  if (right!.kind !== "ellipsis" && right!.kind !== "none") return undefined;
  return isNone === undefined ? undefined : isNone === (operator === "is");
}

/** What `len(name)` is for a tuple. */
function lengthOfTuple(body: PythonBody, call: Expression): number | undefined {
  if (call.kind !== "call" || call.callee.kind !== "name" || call.callee.name !== "len") return undefined;
  const [of] = call.args;
  const type = of?.kind === "name" ? body.typeOf(of.name) : undefined;
  return type && isTuple(type) ? type.elements.length : undefined;
}

/** Whether the parameter `name` has its default `...`. */
function hasDefault(body: PythonBody, name: string): boolean {
  const constant = body.constants.get(name);
  return constant?.kind === "sentinel" && constant.name === "...";
}

/** The questions about the values of an iterable that the code in `iterables.ts` can ask. */
const QUESTIONS: Readonly<Record<string, (element: ValueType | undefined) => boolean>> = {
  _gives_float: (element) => element === "float",
  _gives_int: (element) => element === "int" || element === "bool",
  /** Whether their comparison can run code of the program. */
  _have_code: (element) => element !== undefined && typeof element !== "string",
};

/** The answer to `_question(name)`; undefined for another call. */
function decidedByType(body: PythonBody, { callee, args: [of] }: ExpressionOf<"call">): boolean | undefined {
  if (
    !isOwnCode(body.module.name) ||
    callee.kind !== "name" ||
    !Object.hasOwn(QUESTIONS, callee.name) ||
    of?.kind !== "name"
  )
    return undefined;
  return QUESTIONS[callee.name]!(elementOf(body.typeOf(of.name)!));
}
