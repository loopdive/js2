// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a program writes for a `@dataclass`: the options of the decorator and the fields. */
import { refuse } from "./diagnostics.js";
import { DATACLASSES_MODULE } from "./library.js";
import type { PythonModule } from "./module.js";
import type { ClassDefinition, Declaration, Expression, ExpressionOf, Statement } from "./syntax.js";

const CLASS_OPTIONS = {
  init: true,
  repr: true,
  eq: true,
  order: false,
  unsafe_hash: false,
  frozen: false,
  match_args: true,
  kw_only: false,
  slots: false,
};
export type ClassOptions = typeof CLASS_OPTIONS;

const FIELD_OPTIONS = { init: true, repr: true, compare: true, kw_only: false };

export interface Field extends Declaration, Readonly<typeof FIELD_OPTIONS> {
  /** The default, and what makes one for each call. */
  readonly standard: Expression | undefined;
  readonly factory: Expression | undefined;
  /** Whether the class assigns something to its name. */
  readonly isAssigned: boolean;
}

/** The call of the function `name` of Python's module `dataclasses` that `expression` is; `bare` for the name alone. */
function callIn(
  module: PythonModule,
  expression: Expression | undefined,
  name: string,
): ExpressionOf<"call"> | "bare" | undefined {
  const call = expression?.kind === "call" ? expression : undefined;
  const callee = call?.callee ?? expression;
  if (callee?.kind === "name") {
    const found = module.generic(callee.name);
    if (found?.module.name !== DATACLASSES_MODULE || found.definition.name !== name) return undefined;
  } else if (
    callee?.kind !== "attribute" ||
    callee.name !== name ||
    callee.object.kind !== "name" ||
    module.imports.get(callee.object.name) !== DATACLASSES_MODULE
  )
    return undefined;
  return call ?? "bare";
}

/** The arguments of `call`, all by name; `allowed`: what they can be. */
function namedArguments(call: ExpressionOf<"call">, allowed: readonly string[]): ReadonlyMap<string, Expression> {
  if (call.args.length) refuse("only arguments by name are supported here", call.args[0]!);
  return new Map(
    call.keywords.map(({ name, value }) =>
      name !== undefined && allowed.includes(name)
        ? [name, value]
        : refuse(`the argument '${name ?? "**"}' is not supported here`, value),
    ),
  );
}

/** `standard` with the truth values among `given`. */
function withGiven<T extends Readonly<Record<string, boolean>>>(
  standard: T,
  given: ReadonlyMap<string, Expression> | undefined,
): T {
  const truth = (name: string, otherwise: boolean): boolean => {
    const value = given?.get(name);
    if (!value) return otherwise;
    return value.kind === "bool" ? value.value : refuse(`'${name}' has to be True or False here`, value);
  };
  return Object.fromEntries(Object.entries(standard).map(([name, value]) => [name, truth(name, value)])) as T;
}

/** The options of the only decorator of `definition`, if that is `@dataclass`. */
export function optionsOf(module: PythonModule, { decorators }: ClassDefinition): ClassOptions | undefined {
  const [decorator, ...others] = decorators ?? [];
  const call = others.length ? undefined : callIn(module, decorator, "dataclass");
  if (!call) return undefined;
  return withGiven(CLASS_OPTIONS, call === "bare" ? undefined : namedArguments(call, Object.keys(CLASS_OPTIONS)));
}

/** The field that `statement` of a class declares. */
export function fieldOf(module: PythonModule, statement: Statement, { kw_only }: ClassOptions): Field | undefined {
  if (statement.kind !== "declaration" && statement.kind !== "assign") return undefined;
  const { target, annotation, position } = statement;
  if (target.kind !== "name" || !annotation) return undefined;
  const value = statement.kind === "assign" ? statement.value : undefined;
  const call = callIn(module, value, "field");
  const isCall = call !== undefined && call !== "bare";
  const given = isCall
    ? namedArguments(call, ["default", "default_factory", ...Object.keys(FIELD_OPTIONS)])
    : new Map<string, Expression>();
  const [standard, factory] = [isCall ? given.get("default") : value, given.get("default_factory")];
  if (standard && factory) refuse("a field has a default or a default_factory, not both", factory);
  const options = withGiven({ ...FIELD_OPTIONS, kw_only }, given);
  return { name: target.name, annotation, position, ...options, standard, factory, isAssigned: value !== undefined };
}
