// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8537) The array methods a vector of numbers has, and what each does with its arguments and its elements. This table
 * is the only place that names them for the proof of such vectors (`dynamic/source-number-vectors.ts`); their lowering
 * (`vector-method-lowering.ts`) has one entry for each. A method that is not here keeps the realm array.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

/**
 * How a method takes an argument, which decides whether a missing element may be one: it is `undefined` in JavaScript
 * and NaN in a vector.
 */
export type VectorArgument =
  /** ToNumber is all the method applies to it. */
  | "converted"
  /** It becomes an element. */
  | "stored"
  /** `undefined` means something else than NaN. */
  | "exact"
  /** A function literal whose body can take the place of its calls (`functions/in-place-callback.ts`). */
  | VectorCallback;

export interface VectorCallback {
  /** What the method hands the callback before the array itself, which none may name: `result` is what it answered. */
  readonly parameters: readonly ("element" | "index" | "result")[];
  readonly returns: VectorCallbackResult;
}

/** What the method makes of the callback's answer: a number it keeps, the answer's truth, or nothing. */
export type VectorCallbackResult = "number" | "truth" | "nothing";

export type VectorResult =
  | "number"
  | "boolean"
  /** An element, or `undefined` when there is none. */
  | "element"
  /** A new array. */
  | "vector"
  /** The array itself. */
  | "receiver"
  | "nothing";

export interface VectorMethod {
  readonly arguments: readonly VectorArgument[];
  /** How many of the arguments a call must have. */
  readonly required: number;
  readonly result: VectorResult;
  /** `appends`: one element behind the last. */
  readonly effect: "reads" | "appends" | "writes" | "shrinks";
  /** The method treats a hole, or a stored `undefined`, as no number: the vector must have none. */
  readonly gapless: boolean;
}

const PUSH: VectorMethod = { arguments: ["stored"], required: 1, result: "number", effect: "appends", gapless: false };
const INDEX_OF: VectorMethod = {
  arguments: ["exact", "converted"],
  required: 1,
  result: "number",
  effect: "reads",
  gapless: false,
};
const INCLUDES: VectorMethod = { ...INDEX_OF, result: "boolean", gapless: true };

/** A method that hands its callback each element and reads the length once. */
const visitor = (returns: VectorCallbackResult, result: VectorResult): VectorMethod => ({
  arguments: [{ parameters: ["element", "index"], returns }],
  required: 1,
  result,
  effect: "reads",
  gapless: true,
});
const REDUCE: VectorMethod = {
  ...visitor("number", "number"),
  arguments: [{ parameters: ["result", "element", "index"], returns: "number" }, "exact"],
};

const METHODS = {
  push: PUSH,
  indexOf: INDEX_OF,
  lastIndexOf: INDEX_OF,
  includes: INCLUDES,
  pop: { arguments: [], required: 0, result: "element", effect: "shrinks", gapless: true },
  slice: { arguments: ["converted", "exact"], required: 0, result: "vector", effect: "reads", gapless: false },
  reverse: { arguments: [], required: 0, result: "receiver", effect: "writes", gapless: false },
  fill: {
    arguments: ["stored", "converted", "exact"],
    required: 1,
    result: "receiver",
    effect: "writes",
    gapless: false,
  },
  forEach: visitor("nothing", "nothing"),
  map: visitor("number", "vector"),
  filter: visitor("truth", "vector"),
  find: visitor("truth", "element"),
  some: visitor("truth", "boolean"),
  every: visitor("truth", "boolean"),
  reduce: REDUCE,
  sort: {
    arguments: [{ parameters: ["element", "element"], returns: "number" }],
    required: 0,
    result: "receiver",
    effect: "writes",
    gapless: true,
  },
} satisfies Record<string, VectorMethod>;

export type VectorMethodName = keyof typeof METHODS;

const NUMBER_VECTOR_METHODS: ReadonlyMap<string, VectorMethod> = new Map(Object.entries(METHODS));

/** (#7108) What every lane lowers on a vector of any type: `push`, and three methods that only read the elements. */
export const ANY_VECTOR_METHODS: ReadonlySet<string> = new Set(["push", "indexOf", "includes", "join"]);

export interface VectorMethodCall {
  readonly call: ts.CallExpression;
  readonly receiver: ts.Expression;
  readonly method: VectorMethod;
}

/** `node` calls one of the methods by its name, on whatever receiver. */
export function vectorMethodCall(node: ts.Node): VectorMethodCall | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  const method = NUMBER_VECTOR_METHODS.get(node.expression.name.text);
  return method && { call: node, receiver: node.expression.expression, method };
}

/** The vector itself: a method that answers its receiver (`a.reverse()`) names no other. */
export function sameVector(vector: ts.Expression): ts.Expression {
  const node = skipOuterExpressions(vector);
  const called = vectorMethodCall(node);
  return called?.method.result === "receiver" ? sameVector(called.receiver) : node;
}
