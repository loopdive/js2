// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9067) Conditions that the types of their operands decide, such as `typeof module === "undefined"`. What only
// another environment runs counts for nothing in an audit.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { typeofComparison } from "../../../shared/typeof-comparison.js";
import { ts as api } from "../../../ts-api.js";
import { alwaysEndsIn } from "../../control-flow/jumps.js";
import { isNullish, isPrimitive, keep, type Known, type Type } from "./known.js";

const { SyntaxKind } = api;

/** Undefined for an object that is only known by a name. */
function typeofOf(type: Type): string | undefined {
  if (typeof type !== "string") return type.code ? "function" : "object";
  if (type === "null") return "object";
  if (!isPrimitive(type)) return undefined;
  return type === "int32" ? "number" : type;
}

/** What all types agree on; undefined where they do not, or while none is known. */
function common(known: Known, test: (type: Type) => boolean | undefined): boolean | undefined {
  if (known.open) return undefined;
  const answers = new Set([...known.types].map(test));
  return answers.size === 1 ? [...answers][0] : undefined;
}

/** A primitive type does not tell. */
const truthOf = (type: Type): boolean | undefined =>
  typeof type !== "string" ? true : isNullish(type) ? false : undefined;

/** Whether the condition holds each time that it is asked, or never does, going by what `valueAt` gives so far. */
export function decided(condition: ts.Expression, valueAt: (node: ts.Expression) => Known): boolean | undefined {
  const node = skipOuterExpressions(condition);
  const each = (operand: ts.Expression): boolean | undefined => decided(operand, valueAt);
  if (node.kind === SyntaxKind.TrueKeyword) return true;
  if (node.kind === SyntaxKind.FalseKeyword) return false;
  if (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken) {
    const operand = each(node.operand);
    return operand === undefined ? undefined : !operand;
  }
  const test = typeofComparison(node);
  if (test) {
    const isEqual = common(valueAt(test.operand), (type) => {
      const tag = typeofOf(type);
      return tag === undefined ? undefined : tag === test.tag;
    });
    return isEqual === undefined ? undefined : isEqual !== test.isNegated;
  }
  const kind = api.isBinaryExpression(node) ? node.operatorToken.kind : undefined;
  if (
    api.isBinaryExpression(node) &&
    (kind === SyntaxKind.AmpersandAmpersandToken || kind === SyntaxKind.BarBarToken)
  ) {
    const ends = kind === SyntaxKind.BarBarToken;
    const [left, right] = [each(node.left), each(node.right)];
    if (left === ends || right === ends) return ends;
    return left === undefined || right === undefined ? undefined : !ends;
  }
  return common(valueAt(node), truthOf);
}

/** The primitive types that `typeof` tells from all others. */
const PRIMITIVE_TAGS: ReadonlySet<string> = new Set(["number", "string", "boolean", "bigint", "symbol", "undefined"]);

/** What `value` is where its `typeof` is one of `tags`, or, with `isOther`, where it is none of them. */
function withTypeof(value: Known, tags: readonly string[], isOther: boolean): Known {
  const arePrimitive = tags.every((tag) => PRIMITIVE_TAGS.has(tag));
  const kept = keep(value, (type) => {
    const own = typeofOf(type);
    return own === undefined ? isOther || !arePrimitive : tags.includes(own) !== isOther;
  });
  return isOther || !arePrimitive || !kept.open ? kept : { types: new Set([...kept.types, ...tags]) };
}

const isName = (node: ts.Expression, name: string): boolean => api.isIdentifier(node) && node.text === name;

/** What the variable `name`, which is `value`, is once `condition` has come out as `holds`. */
export function afterTest(name: string, value: Known, condition: ts.Expression, holds: boolean): Known {
  const node = skipOuterExpressions(condition);
  if (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken)
    return afterTest(name, value, node.operand, !holds);
  const test = typeofComparison(node);
  if (test) return isName(test.operand, name) ? withTypeof(value, [test.tag], test.isNegated === holds) : value;
  // `a && b` tells something of both where it holds, `a || b` where it does not.
  const both = holds ? SyntaxKind.AmpersandAmpersandToken : SyntaxKind.BarBarToken;
  return api.isBinaryExpression(node) && node.operatorToken.kind === both
    ? afterTest(name, afterTest(name, value, node.left, holds), node.right, holds)
    : value;
}

const isJump = (statement: ts.Statement): boolean =>
  api.isReturnStatement(statement) || api.isThrowStatement(statement) || api.isBreakOrContinueStatement(statement);

/** Whether nothing behind `statement` runs after it. */
export const jumpsAway = (statement: ts.Statement | undefined): boolean =>
  statement !== undefined && alwaysEndsIn(statement, isJump);

/** The same in a clause of `switch (typeof name)`, which a clause above may run into. */
export function inClause(name: string, value: Known, at: ts.CaseOrDefaultClause): Known {
  const { parent: block } = at;
  const operand = skipOuterExpressions(block.parent.expression);
  if (!api.isTypeOfExpression(operand) || !isName(skipOuterExpressions(operand.expression), name)) return value;
  const tagOf = (each: ts.CaseOrDefaultClause): string | undefined =>
    api.isCaseClause(each) && api.isStringLiteralLike(each.expression) ? each.expression.text : undefined;
  const { clauses } = block;
  const clause = clauses.indexOf(at);
  let first = clause;
  while (first > 0 && !jumpsAway(clauses[first - 1]!.statements.at(-1))) first--;
  const tags = clauses.slice(first, clause + 1).map(tagOf);
  if (tags.every((tag) => tag !== undefined)) return withTypeof(value, tags, false);
  const others = clauses.map(tagOf).filter((tag) => tag !== undefined);
  return first === clause && api.isDefaultClause(at) ? withTypeof(value, others, true) : value;
}
