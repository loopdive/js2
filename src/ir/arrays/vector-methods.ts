// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8537) The methods of Array.prototype a vector has, and what each takes, answers and does to it. No other module
 * lists them: the element inference asks which uses keep an array in its function, the proof of number vectors which
 * calls a vector answers as JavaScript does.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

/** A value the method stores as an element, a number it reads, or the separator of `join`. */
export type VectorArgument = "stored" | "number" | "text";

/**
 * What the call evaluates to. An `element` may be missing: it is `undefined` then. The `receiver` is the vector itself,
 * a `vector` a new one with elements of the receiver.
 */
type VectorResult = "number" | "boolean" | "text" | "element" | "receiver" | "vector";

interface VectorMethod {
  readonly takes: readonly VectorArgument[];
  /** How many of the arguments a call must have. */
  readonly needs: number;
  readonly answers: VectorResult;
  /** The vector may be shorter afterwards. */
  readonly shrinks?: true;
  /** A missing element is not skipped but read as `undefined`, which this method tells from NaN. */
  readonly readsMissing?: true;
}

const SEARCH = { takes: ["number", "number"], needs: 1 } as const;

const VECTOR_METHODS: ReadonlyMap<string, VectorMethod> = new Map<string, VectorMethod>([
  ["push", { takes: ["stored"], needs: 1, answers: "number" }],
  ["pop", { takes: [], needs: 0, answers: "element", shrinks: true }],
  ["indexOf", { ...SEARCH, answers: "number" }],
  ["lastIndexOf", { ...SEARCH, answers: "number" }],
  ["includes", { ...SEARCH, answers: "boolean", readsMissing: true }],
  ["join", { takes: ["text"], needs: 0, answers: "text", readsMissing: true }],
  ["slice", { takes: ["number", "number"], needs: 0, answers: "vector" }],
  ["reverse", { takes: [], needs: 0, answers: "receiver" }],
  ["fill", { takes: ["stored", "number", "number"], needs: 1, answers: "receiver" }],
]);

export interface VectorMethodCall extends VectorMethod {
  readonly receiver: ts.Expression;
  readonly arguments: readonly ts.Expression[];
}

/** `node` as a call of one of the methods, with arguments the method takes. The receiver may be anything. */
export function vectorMethodCall(node: ts.Node): VectorMethodCall | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || ts.isOptionalChain(node))
    return undefined;
  const { expression: callee, arguments: args } = node;
  const method = VECTOR_METHODS.get(callee.name.text);
  if (method === undefined || args.length < method.needs || args.length > method.takes.length) return undefined;
  if (args.some(ts.isSpreadElement)) return undefined;
  return { ...method, receiver: callee.expression, arguments: args };
}

/** The values the call stores as elements. */
export function storedArguments(call: VectorMethodCall): readonly ts.Expression[] {
  return call.arguments.filter((_, position) => call.takes[position] === "stored");
}

/** The vector whose elements `node` evaluates to a vector of, if it is a call that does. */
export function vectorOfResult(node: ts.Expression): ts.Expression | undefined {
  const call = vectorMethodCall(skipOuterExpressions(node));
  return call?.answers === "vector" || call?.answers === "receiver" ? call.receiver : undefined;
}
