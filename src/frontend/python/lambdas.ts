// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `lambda`: a struct with the local variables it uses. Its type says which code it runs, so every call of it is a direct one,
 * of a function without types (`generic.ts`) that takes these variables in front of its own parameters.
 */
import { boundArguments } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import { callInstance } from "./generic.js";
import { isLambda, isUsedNow, LambdaType } from "./lambda-type.js";
import { namesIn } from "./names.js";
import { codeForCall } from "./partials.js";
import type { Expression, ExpressionOf, FunctionDefinition, Parameter, Statement } from "./syntax.js";
import { elementsOf, newTuple, type TupleValue } from "./tuples.js";

export type LambdaValue = PythonValue & { readonly type: LambdaType };
export const isLambdaValue = (value: PythonValue): value is LambdaValue => isLambda(value.type);

const codeOf = (lambda: ExpressionOf<"lambda">): readonly Statement[] =>
  derived(lambda, ({ body: value, position }): readonly Statement[] => [{ kind: "return", value, position }]);

/** The function that `at` makes. Python looks at a variable when the function runs, so a changing one can be of no use. */
export function newLambda(body: PythonBody, at: ExpressionOf<"lambda">): LambdaValue {
  const { parameters, position } = at;
  const own = new Set(parameters.map(({ name }) => name));
  const names = [...new Set(freeNames(at.body, own))].filter((name) => body.isLocal(name));
  const changing = names.find((name) => body.canChange(name));
  if (changing && !isUsedNow(at))
    refuse(
      `a lambda that uses the variable '${changing}', which changes, is only supported where it runs at once, such as a key`,
      at,
    );
  const held = newTuple(
    body,
    names.map((name) => body.read(name, at)),
  ) as TupleValue;
  const definition: FunctionDefinition = {
    kind: "function",
    name: `<lambda ${position.line}:${position.column}>`,
    parameters: [
      ...names.map((name): Parameter => {
        const changes = body.canChange(name);
        return { name, annotation: undefined, standard: undefined, position, changes };
      }),
      ...parameters,
    ],
    returns: undefined,
    body: codeOf(at),
    position,
  };
  return { type: body.module.lambda(new LambdaType(held.type, { module: body.module, definition })), id: held.id };
}

/** Undefined: it returns None. */
export function callLambda(
  body: PythonBody,
  { type, id }: LambdaValue,
  at: ExpressionOf<"call">,
): PythonValue | undefined {
  const { held, partial } = type;
  const code = partial ? { ...type.code, definition: codeForCall(type.code, partial, at) } : type.code;
  const { length } = held.elements;
  const own = code.definition.parameters.slice(length);
  const wrong = own.find(({ rest, standard }) => rest || standard);
  if (wrong) refuse("a lambda with '*' or a default is not supported", wrong);
  const inside = held.elements.map((_, index) => elementsOf(body, { type: held, id })(index));
  // Those of a partial function come in the order of the call, whose names its code passes on.
  const args = partial
    ? [...at.args, ...at.keywords.map(({ value }) => value)].map((value) => body.value(value))
    : boundArguments("<lambda>", own, at, (value) => body.value(value));
  return callInstance(body, code, [...inside, ...args], at);
}

/** The names in `code` that it does not bind itself, beyond those in `bound`. */
function freeNames(code: unknown, bound: ReadonlySet<string>): readonly string[] {
  if (typeof code !== "object" || code === null) return [];
  const inside = (parts: unknown, names: ReadonlySet<string> = bound): readonly string[] =>
    Object.values(parts as object).flatMap((part) => freeNames(part, names));
  const expression = code as Expression;
  if (expression.kind === "name") return bound.has(expression.name) ? [] : [expression.name];
  if (expression.kind === "lambda")
    return freeNames(expression.body, new Set([...bound, ...expression.parameters.map(({ name }) => name)]));
  if (expression.kind !== "comprehension") return inside(expression);
  const { clauses, element, key } = expression;
  const targets = new Set([...bound, ...clauses.flatMap(({ target }) => namesIn(target))]);
  // Only the first iterable is evaluated outside.
  const [first, ...others] = clauses;
  return [...freeNames(first!.iterable, bound), ...inside([element, key, first!.conditions, others], targets)];
}
