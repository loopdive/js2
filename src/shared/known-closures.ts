// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../ts-api.js";

/** (#9173) What a closure gets and gives in every call: a number, or a value of any type. */
export interface KnownClosure {
  readonly parameters: readonly ("number" | "any")[];
  readonly result: "number" | "any";
  /** (#10847) Of a call: the closure that it runs, where that is always the same one. */
  readonly only?: ts.FunctionLikeDeclaration;
}

/**
 * The closures the compiler knows every call of (`ir/functions/known-closures.ts`), and those calls, which
 * reach no other function. Keyed by the source, whose program is analyzed once.
 */
const known = new WeakMap<ts.Node, KnownClosure>();

export function recordKnownClosure(
  node: ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.CallExpression,
  form: KnownClosure,
): void {
  known.set(node, form);
}

export const knownClosureOf = (node: ts.Node): KnownClosure | undefined => known.get(node);
