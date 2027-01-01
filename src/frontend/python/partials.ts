// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `functools.partial`: a function like that of a `lambda` (`lambdas.ts`), which holds the arguments that are given early.
 * Its code depends on what a call adds, so each kind of call gets one.
 */
import { keywordsOf } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import { staticMethod } from "./instances.js";
import { calleeInLibrary } from "./library-calls.js";
import { LambdaType, type PartialCall } from "./lambda-type.js";
import type { LambdaValue } from "./lambdas.js";
import type { Expression, ExpressionOf, FunctionDefinition, Node, Parameter } from "./syntax.js";
import { newTuple, type TupleValue } from "./tuples.js";

/** The parameters of the made functions, whose names no program can write. */
export const HELD = (index: number): string => `<held ${index}>`;
const ADDED = (index: number): string => `<added ${index}>`;

export const parameter = (name: string, position: Node["position"]): Parameter => ({
  name,
  annotation: undefined,
  standard: undefined,
  position,
});

/** `partial(function, *args, **keywords)` */
export function newPartial(body: PythonBody, at: ExpressionOf<"call">): LambdaValue {
  const [callee, ...args] = at.args;
  if (!callee) return refuse("partial() needs a function", at);
  const keywords = keywordsOf(at);
  // A name or an attribute stands for the function itself, everything else for a value that is one.
  const inside =
    callee.kind === "attribute" ? (calleeInLibrary(body, callee) ?? staticMethod(body, callee)) : undefined;
  const isNamed = callee.kind === "name" ? !body.isVariable(callee.name) : inside !== undefined;
  if (isNamed && callee.kind === "name" && body.module.isOwnFunction(callee.name))
    body.useOfCallee({ module: body.module, name: callee.name }, callee);
  const given = [...(isNamed ? [] : [callee]), ...args, ...keywords.map(({ value }) => value)];
  const { position } = at;
  const definition: FunctionDefinition = {
    kind: "function",
    // `*args` can stand for another number of values each time.
    name: `<partial ${position.line}:${position.column}:${given.length}>`,
    parameters: given.map((_, index) => parameter(HELD(index), position)),
    returns: undefined,
    body: [],
    position,
  };
  const partial = {
    callee: isNamed ? callee : undefined,
    count: args.length,
    keywords: keywords.map(({ name }) => name),
  };
  return holding(
    body,
    given.map((value) => body.value(value)),
    definition,
    partial,
  );
}

/** The function `definition` of this module with `values` for its first parameters. */
export function holding(
  body: PythonBody,
  values: readonly PythonValue[],
  definition: FunctionDefinition,
  partial?: PartialCall,
): LambdaValue {
  const held = newTuple(body, values) as TupleValue;
  const type = new LambdaType(held.type, { module: body.module, definition }, partial);
  return { type: body.module.lambda(type), id: held.id };
}

/** The function that the call `at` of a partial one runs: `definition` holds the first arguments. */
export function codeForCall(
  { definition }: LambdaType["code"],
  partial: PartialCall,
  at: ExpressionOf<"call">,
): FunctionDefinition {
  const names = keywordsOf(at).map(({ name }) => name);
  const name = `${definition.name}(${[at.args.length, ...names].join()})`;
  // The same one in each translation of the program, as `derived` says.
  const known = derived(definition.position, () => new Map<string, FunctionDefinition>());
  const found = known.get(name) ?? { ...definition, name, ...codeWith(definition, partial, at.args.length, names) };
  known.set(name, found);
  return found;
}

/** The parameters and the body for `count` more arguments without names and those called `names`. */
function codeWith(
  { position, parameters }: FunctionDefinition,
  { callee, count: held, keywords }: PartialCall,
  count: number,
  names: readonly string[],
): Pick<FunctionDefinition, "parameters" | "body"> {
  const name = (text: string): Expression => ({ kind: "name", name: text, position });
  const own = parameters.map((each) => name(each.name));
  const early = callee ? own : own.slice(1);
  const kept = keywords
    .map((keyword, index) => ({ name: keyword, value: early[held + index]! }))
    .filter((each) => !names.includes(each.name));
  const added = Array.from({ length: count + names.length }, (_, index) => parameter(ADDED(index), position));
  const later = added.map((each) => name(each.name));
  const value: Expression = {
    kind: "call",
    callee: callee ?? own[0]!,
    args: [...early.slice(0, held), ...later.slice(0, count)],
    keywords: [...kept, ...names.map((each, index) => ({ name: each, value: later[count + index]! }))],
    position,
  };
  return { parameters: [...parameters, ...added], body: [{ kind: "return", value, position }] };
}
