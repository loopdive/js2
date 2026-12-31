// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `functools.partial`: a function like that of a `lambda` (`lambdas.ts`), which holds the arguments that are given early.
 * Its code depends on what a call adds, so each kind of call gets one.
 */
import { refuseStars } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import { calleeInLibrary } from "./library-calls.js";
import { LambdaType, type PartialCall } from "./lambda-type.js";
import type { LambdaValue } from "./lambdas.js";
import type { Expression, ExpressionOf, FunctionDefinition } from "./syntax.js";
import { newTuple, type TupleValue } from "./tuples.js";

/** The parameters of the made functions, whose names no program can write. */
const HELD = (index: number): string => `<held ${index}>`;
const ADDED = (index: number): string => `<added ${index}>`;

/** `partial(function, *args, **keywords)` */
export function newPartial(body: PythonBody, at: ExpressionOf<"call">): LambdaValue {
  const [callee, ...args] = at.args;
  if (!callee) return refuse("partial() needs a function", at);
  const keywords = refuseStars(at);
  // A name or an attribute stands for the function itself, everything else for a value that is one.
  const isNamed = callee.kind === "name" ? !body.isVariable(callee.name) : calleeInLibrary(body, callee) !== undefined;
  if (isNamed && callee.kind === "name" && body.module.isOwnFunction(callee.name))
    body.useOfCallee({ module: body.module, name: callee.name }, callee);
  const given = [...(isNamed ? [] : [callee]), ...args, ...keywords.map(({ value }) => value)];
  const held = newTuple(
    body,
    given.map((value) => body.value(value)),
  ) as TupleValue;
  const { position } = at;
  const definition: FunctionDefinition = {
    kind: "function",
    name: `<partial ${position.line}:${position.column}>`,
    parameters: given.map((_, index) => ({ name: HELD(index), annotation: undefined, standard: undefined, position })),
    returns: undefined,
    body: [],
    position,
  };
  const partial = {
    callee: isNamed ? callee : undefined,
    count: args.length,
    keywords: keywords.map(({ name }) => name),
  };
  const type = new LambdaType(held.type, { module: body.module, definition }, partial);
  return { type: body.module.lambda(type), id: held.id };
}

/** The function that the call `at` of a partial one runs: `definition` holds the first arguments. */
export function codeForCall(
  { definition }: LambdaType["code"],
  { callee, count, keywords }: PartialCall,
  at: ExpressionOf<"call">,
): FunctionDefinition {
  const names = refuseStars(at).map(({ name }) => name);
  const { position, parameters } = definition;
  const shape = `${at.args.length}${names.map((name) => `,${name}`).join("")}`;
  const make = (): FunctionDefinition => {
    const name = (text: string): Expression => ({ kind: "name", name: text, position });
    const own = parameters.map((each) => name(each.name));
    const early = callee ? own : own.slice(1);
    const added = at.args.map((_, index) => ADDED(index));
    const kept = keywords.flatMap((keyword, index) =>
      names.includes(keyword) ? [] : [{ name: keyword, value: early[count + index]! }],
    );
    const value: Expression = {
      kind: "call",
      callee: callee ?? own[0]!,
      args: [...early.slice(0, count), ...added.map(name)],
      keywords: [...kept, ...names.map((each) => ({ name: each, value: name(each) }))],
      position,
    };
    const open = [...added, ...names].map((each) => ({
      name: each,
      annotation: undefined,
      standard: undefined,
      position,
    }));
    return {
      ...definition,
      name: `${definition.name}(${shape})`,
      parameters: [...parameters, ...open],
      body: [{ kind: "return", value, position }],
    };
  };
  const known = derived(position, () => new Map<string, FunctionDefinition>());
  const found = known.get(shape) ?? make();
  known.set(shape, found);
  return found;
}
