// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9345) Whether a program may call an Array method on a string: `Array.prototype.some.call(text, f)`,
 * `[].slice.apply(text)`, or `slice.call(text)` where a variable takes the method (`const { slice } = []`,
 * `slice = [].slice`). ToObject makes a String object of such a receiver, which the realm has to hold.
 *
 * By spelling, so a method that reaches its call another way (through a parameter, `Function.prototype.call.bind`) is
 * missed; its call on a string then throws the error for code that is not supported.
 */
import { outermostParenthesized, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { methodRead, methodTaken } from "../analysis/borrowed-methods.js";
import { BUILTIN_RUNG_NAMES } from "../program/builtin-prototype-keys.js";

const ARRAY_METHODS: ReadonlySet<string> = new Set(BUILTIN_RUNG_NAMES.array);

const isArrayMethod = (name: string | undefined): boolean => name !== undefined && ARRAY_METHODS.has(name);

/** The callee and the receiver of `node` where it is `f.call(receiver, …)` or `f.apply(receiver, …)`. */
function borrowedCall(node: ts.Node): readonly [callee: ts.Expression, receiver: ts.Expression] | undefined {
  if (!ts.isPropertyAccessExpression(node) || (node.name.text !== "call" && node.name.text !== "apply"))
    return undefined;
  const use = outermostParenthesized(node);
  if (!ts.isCallExpression(use.parent) || use.parent.expression !== use) return undefined;
  const [receiver] = use.parent.arguments;
  return receiver && [skipOuterExpressions(node.expression), receiver];
}

/** `mayBeString` answers for a receiver, one of unknown type included; without it every receiver may be one. */
export function borrowsArrayMethodForString(
  sourceFiles: readonly ts.SourceFile[],
  mayBeString: (receiver: ts.Expression) => boolean = () => true,
): boolean {
  const takers = new Set<string>();
  const calledOnString = new Set<string>();
  const visit = (node: ts.Node): boolean => {
    const [variable, method] = methodTaken(node) ?? [];
    if (variable !== undefined && isArrayMethod(method)) takers.add(variable);
    const [callee, receiver] = borrowedCall(node) ?? [];
    if (callee && receiver && mayBeString(receiver)) {
      if (isArrayMethod(methodRead(callee))) return true;
      if (ts.isIdentifier(callee)) calledOnString.add(callee.text);
    }
    return ts.forEachChild(node, visit) ?? false;
  };
  return sourceFiles.some(visit) || [...calledOnString].some((name) => takers.has(name));
}
