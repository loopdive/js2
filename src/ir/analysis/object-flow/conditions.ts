// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9067) Conditions that the types of their operands decide, such as `typeof module === "undefined"`. What only
// another environment runs counts for nothing in an audit. (#9999, #10051) A compiled program runs in one environment:
// there, only names and properties decide that are missing for certain, or that are of the language for certain.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { typeofComparison } from "../../../shared/typeof-comparison.js";
import { ts as api } from "../../../ts-api.js";
import { leavesEarly } from "../../control-flow/jumps.js";
import { onlyBuiltIn } from "./only-built-in.js";
import { isNullish, isNumber, isPrimitive, isText, keep, type Known, type Type } from "./known.js";

const { SyntaxKind } = api;

/** `typeof` of a value of the type. Undefined for an object that is only known by a name. */
export function typeofOf(type: Type): string | undefined {
  if (typeof type !== "string") return type.code ? "function" : "object";
  if (type === "null") return "object";
  if (!isPrimitive(type)) return undefined;
  if (isText(type)) return "string";
  return isNumber(type) ? "number" : type;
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

/** (#10051) A function of the language that has kept its prototype. */
const isPlainFunction = (type: Type): boolean =>
  typeof type !== "string" && type.isBuiltIn && onlyBuiltIn(type.prototypes) === "Function.prototype";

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
  if (api.isBinaryExpression(node) && kind === SyntaxKind.InstanceOfKeyword)
    return onlyBuiltIn(valueAt(node.right)) === "Function" && common(valueAt(node.left), isPlainFunction)
      ? true
      : undefined;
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

/** The text that a clause of `switch (typeof x)` compares with. */
const tagOf = (clause: ts.CaseOrDefaultClause): string | undefined =>
  api.isCaseClause(clause) && api.isStringLiteralLike(clause.expression) ? clause.expression.text : undefined;

/** The clauses up to `clause` from which control runs into it. */
function clausesInto(clause: ts.CaseOrDefaultClause): readonly ts.CaseOrDefaultClause[] {
  const { clauses } = clause.parent;
  const last = clauses.indexOf(clause);
  let first = last;
  while (first > 0 && !clauses[first - 1]!.statements.some(leavesEarly)) first--;
  return clauses.slice(first, last + 1);
}

/** What the variable `name`, which is `value`, is in `clause`, where the `switch` is over its `typeof`. */
export function inClause(name: string, value: Known, clause: ts.CaseOrDefaultClause): Known {
  const operand = skipOuterExpressions(clause.parent.parent.expression);
  if (!api.isTypeOfExpression(operand) || !isName(skipOuterExpressions(operand.expression), name)) return value;
  const tags = clausesInto(clause).map(tagOf);
  if (tags.every((tag) => tag !== undefined)) return withTypeof(value, tags, false);
  if (!api.isDefaultClause(clause) || tags.length > 1) return value;
  const others = clause.parent.clauses.map(tagOf).filter((tag) => tag !== undefined);
  return withTypeof(value, others, true);
}
