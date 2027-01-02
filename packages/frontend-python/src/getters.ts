// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `itemgetter`, `attrgetter` and `methodcaller` of `operator`: the function that each call makes. */
import type { PythonBody } from "./body.js";
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import type { LambdaValue } from "./lambdas.js";
import { HELD, holding, parameter } from "./partials.js";
import type { Expression, ExpressionOf, FunctionDefinition } from "./syntax.js";

type Call = ExpressionOf<"call">;

/** What stands for an argument in the code of the function: Python evaluates it once, when it makes the function. */
type Early = (argument: Expression) => Expression;

/** The parameter, whose name no program can write. */
const OBJECT_NAME = "<object>";

const CONSTANTS: ReadonlySet<Expression["kind"]> = new Set(["int", "float", "str", "bool", "none"] as const);

const GETTERS: Readonly<Record<string, (object: Expression, at: Call, early: Early) => Expression>> = {
  itemgetter: (object, { args, keywords, position }, early) => {
    if (keywords.length) refuse("itemgetter() takes no keyword arguments", keywords[0]!.value);
    return oneOrAll("itemgetter", args.map(early), position, (index) => ({ kind: "index", object, index, position }));
  },
  attrgetter: (object, { args, keywords, position }) => {
    if (keywords.length) refuse("attrgetter() takes no keyword arguments", keywords[0]!.value);
    return oneOrAll("attrgetter", args, position, (path) =>
      written(path, "attrgetter")
        .split(".")
        .reduce((inside, name): Expression => ({ kind: "attribute", object: inside, name, position }), object),
    );
  },
  methodcaller: (object, { args: [method, ...args], keywords, position }, early) => {
    if (!method) return refuse("methodcaller() needs the name of a method", { position });
    return {
      kind: "call",
      callee: { kind: "attribute", object, name: written(method, "methodcaller"), position },
      args: args.map(early),
      keywords: keywords.map(({ name, value }) => ({ name, value: early(value) })),
      position,
    };
  },
};

export const isGetter = (name: string): boolean => Object.hasOwn(GETTERS, name);

/** What the call `at` of the function `name`, one of the three, gives. */
export function newGetter(body: PythonBody, name: string, at: Call): LambdaValue {
  const { given, definition } = derived(at, (call) => codeFor(name, call));
  return holding(
    body,
    given.map((value) => body.value(value)),
    definition,
  );
}

/** The function for `call`, with the arguments that it holds. A constant stands in the code: it can be the place in a tuple. */
function codeFor(name: string, call: Call): { given: readonly Expression[]; definition: FunctionDefinition } {
  const { position } = call;
  const given: Expression[] = [];
  const early: Early = (value) => {
    if (CONSTANTS.has((value.kind === "negate" ? value.operand : value).kind)) return value;
    given.push(value);
    return { kind: "name", name: HELD(given.length - 1), position };
  };
  const value = GETTERS[name]!({ kind: "name", name: OBJECT_NAME, position }, call, early);
  const parameters = [...given.map((_, index) => HELD(index)), OBJECT_NAME].map((each) => parameter(each, position));
  const definition: FunctionDefinition = {
    kind: "function",
    name: `<${name} ${position.line}:${position.column}>`,
    parameters,
    returns: undefined,
    body: [{ kind: "return", value, position }],
    position,
  };
  return { given, definition };
}

/** One value by itself, several as a tuple. */
function oneOrAll(
  name: string,
  args: readonly Expression[],
  position: Call["position"],
  get: (arg: Expression) => Expression,
): Expression {
  if (!args.length) refuse(`${name}() needs an argument`, { position });
  const elements = args.map(get);
  return elements.length === 1 ? elements[0]! : { kind: "tuple", elements, position };
}

const written = (value: Expression, name: string): string =>
  value.kind === "str" ? value.value : refuse(`${name}() needs the name as a text`, value);
