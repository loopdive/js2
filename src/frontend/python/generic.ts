// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Functions without types, those of Python's library: every combination of argument types gets a function of its own,
 * whose result has the type that its code returns. An argument that is None or a function is a part of that combination.
 */
import { boundArguments } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { builtin } from "./builtins.js";
import { PythonCompileError, refuse } from "./diagnostics.js";
import { elementOf } from "./iterators.js";
import { ITERABLES_MODULE } from "./library.js";
import type { PythonModule } from "./module.js";
import type { Expression, ExpressionOf, FunctionDefinition, Node } from "./syntax.js";
import { keyOf, type ValueType } from "./types.js";

/** What a parameter always is in the function made for a call. */
export type Constant =
  | { readonly kind: "none" }
  /** What `name` means in `module`: a function or a class of the program, of the library or of Python itself. */
  | { readonly kind: "function"; readonly module: PythonModule; readonly name: string };

export interface GenericFunction {
  readonly module: PythonModule;
  readonly definition: FunctionDefinition;
}

type Argument = PythonValue | Constant;
export type ArgumentType = ValueType | Constant;

export const isConstant = (type: ArgumentType): type is Constant => typeof type === "object" && "kind" in type;

const nameOf = (constant: Constant): string =>
  constant.kind === "none" ? "None" : `${constant.module.name}.${constant.name}`;

/** The same text for the same function. */
export const argumentKey = (type: ArgumentType): string => (isConstant(type) ? nameOf(type) : keyOf(type));

/** Undefined: the call returns None. */
export function callGeneric(
  body: PythonBody,
  { module, definition }: GenericFunction,
  at: ExpressionOf<"call">,
  lower: (expression: Expression) => PythonValue,
): PythonValue | undefined {
  const { name, parameters } = definition;
  // A default that is a name would be looked up in the program.
  if (parameters.some(({ rest, standard }) => rest || standard?.kind === "name"))
    refuse(`${module.name}.${name}() is not supported`, at);
  const args = boundArguments(name, parameters, at, (value) => argumentOf(body, value, lower));
  const types = args.map((arg) => ("id" in arg ? arg.type : arg));
  const values = args.filter((arg) => "id" in arg);
  return called(body, { module, definition }, types, values, at);
}

/** Call `generic` with `values`, one for each parameter. */
export const callInstance = (
  body: PythonBody,
  generic: GenericFunction,
  values: readonly PythonValue[],
  at: Node,
): PythonValue | undefined =>
  called(
    body,
    generic,
    values.map(({ type }) => type),
    values,
    at,
  );

function called(
  body: PythonBody,
  { module, definition }: GenericFunction,
  types: readonly ArgumentType[],
  values: readonly PythonValue[],
  at: Node,
): PythonValue | undefined {
  try {
    return body.call(module.instance(definition, types), values, at);
  } catch (error) {
    if (!(error instanceof PythonCompileError)) throw error;
    const args = types.map((type) => (isConstant(type) ? nameOf(type) : `${type}`)).join(", ");
    const origin = module.name === ITERABLES_MODULE ? "" : ` of the module ${module.name}`;
    return refuse(`${definition.name}(${args})${origin}: ${error.detail}`, at);
  }
}

function argumentOf(body: PythonBody, value: Expression, lower: (expression: Expression) => PythonValue): Argument {
  if (value.kind === "none") return { kind: "none" };
  if (value.kind !== "name") return lower(value);
  const { name } = value;
  const { module } = body;
  const constant = body.constants.get(name);
  if (constant) return constant;
  if (body.isVariable(name)) return lower(value);
  if (module.isOwnFunction(name)) body.useOfCallee({ module, name }, value);
  else if (!builtin(name)) return lower(value);
  return { kind: "function", module, name };
}

/** What `condition` surely is in a function made for a call, by the types alone, such as whether a name is None. */
export function decided(body: PythonBody, condition: Expression): boolean | undefined {
  if (condition.kind === "not") {
    const inner = decided(body, condition.operand);
    return inner === undefined ? undefined : !inner;
  }
  if (condition.kind === "call" && body.module.name === ITERABLES_MODULE) return givesFloat(body, condition);
  if (!body.owner?.constants || condition.kind !== "comparison" || condition.operators.length > 1) return undefined;
  const [operator] = condition.operators;
  const [left, right] = condition.operands;
  if ((operator !== "is" && operator !== "is not") || left!.kind !== "name" || right!.kind !== "none") return undefined;
  const isNone = body.isNone(left!.name);
  return isNone === undefined ? undefined : isNone === (operator === "is");
}

/** `_gives_float(name)` in `iterables.ts`; undefined for another call. */
function givesFloat(body: PythonBody, { callee, args: [of] }: ExpressionOf<"call">): boolean | undefined {
  if (callee.kind !== "name" || callee.name !== "_gives_float" || of?.kind !== "name") return undefined;
  const type = body.typeOf(of.name);
  return type !== undefined && elementOf(type) === "float";
}
