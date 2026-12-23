// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import ts from "typescript";
import { stripParens } from "../../shared/binding-writes.js";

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
 * is not that shape or the operand reads no unshadowed ambient global. `memberTagOf`:
 * (#8754) the same proof for one spelled as a member of the global object.
 * `tagOf` is the caller's proof (selector / from-ast each own one); the
 * same fold decides which conditional arm is live on both sides, so the
 * selector never admits a dead arm from-ast would then have to lower
 * (`typeof JSON !== "undefined" ? JSON.stringify(v) : '"' + v + '"'` in
 * assert.js — the dead arm is a dynamic `+` the IR does not lower).
 */
export function foldAmbientTypeofComparison(
  expr: ts.Expression,
  tagOf: (identifier: ts.Identifier) => string | undefined,
  memberTagOf?: (operand: ts.Expression) => string | undefined,
): boolean | undefined {
  const e = stripParens(expr);
  if (!ts.isBinaryExpression(e)) return undefined;
  const op = e.operatorToken.kind;
  const negate =
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken
      ? true
      : op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken
        ? false
        : undefined;
  if (negate === undefined) return undefined;
  const left = stripParens(e.left);
  const right = stripParens(e.right);
  const [probe, literal] = ts.isTypeOfExpression(left) ? [left, right] : [right, left];
  if (!ts.isTypeOfExpression(probe) || !ts.isStringLiteralLike(literal)) return undefined;
  const operand = stripParens(probe.expression);
  const tag = ts.isIdentifier(operand) ? tagOf(operand) : memberTagOf?.(operand);
  if (tag === undefined) return undefined;
  return (tag === literal.text) !== negate;
}
