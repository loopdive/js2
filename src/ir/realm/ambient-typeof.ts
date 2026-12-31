// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";
import { typeofComparison } from "../../shared/typeof-comparison.js";

/**
 * (#7106 S1b) `typeof <ambient global>` for the globals every lane provides:
 * the fold the selector admits and from-ast emits as a string constant. Only
 * an UNSHADOWED ambient binding (checker-proven, not a module binding, not in
 * the local scope) reaches this table; a user `var JSON = …` never does.
 * Deliberately short — the namespaces and constructors the test262 harness
 * probes (`typeof JSON !== "undefined"` in assert.js).
 */
export const AMBIENT_TYPEOF_TAGS: Readonly<Record<string, "object" | "function">> = Object.freeze({
  JSON: "object",
  Math: "object",
  Reflect: "object",
  Object: "function",
  Function: "function",
  Array: "function",
  String: "function",
  Number: "function",
  Boolean: "function",
  Symbol: "function",
  Error: "function",
  TypeError: "function",
  RangeError: "function",
  Date: "function",
  RegExp: "function",
  Promise: "function",
});

/**
 * (#7106 S1b) Fold `typeof <ambient global> (===|!==|==|!=) "<literal>"` (either
 * operand order) to its constant verdict, or `undefined` when the expression
 * is not that shape or the identifier is not an unshadowed ambient global.
 * `tagOf` is the caller's proof (selector / from-ast each own one); the
 * same fold decides which conditional arm is live on both sides, so the
 * selector never admits a dead arm from-ast would then have to lower
 * (`typeof JSON !== "undefined" ? JSON.stringify(v) : '"' + v + '"'` in
 * assert.js — the dead arm is a dynamic `+` the IR does not lower).
 */
export function foldAmbientTypeofComparison(
  expr: ts.Expression,
  tagOf: (identifier: ts.Identifier) => string | undefined,
): boolean | undefined {
  const comparison = typeofComparison(expr);
  if (!comparison || !ts.isIdentifier(comparison.operand)) return undefined;
  const tag = tagOf(comparison.operand);
  return tag === undefined ? undefined : (tag === comparison.tag) !== comparison.isNegated;
}
