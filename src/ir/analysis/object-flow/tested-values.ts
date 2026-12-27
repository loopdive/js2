// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10134) What a variable can be where conditions on it have passed: neither null nor a text at the end of
 * `if (x === null) …; else if (typeof x === "string") …; else x.run()`. Only for variables with one value.
 */
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { typeofComparison } from "../../../shared/typeof-comparison.js";
import { ts as api } from "../../../ts-api.js";
import { leavesEarly } from "../../control-flow/jumps.js";
import { typeofOf } from "./conditions.js";
import { canBeFalsy, isNullish, isPrimitive, join, keep, type Known, only, type Type } from "./known.js";
import { runsApart } from "./start-up.js";

const { SyntaxKind } = api;

/** A condition that code at some place runs behind, and what it gave. */
interface Passed {
  readonly condition: ts.Expression;
  readonly holds: boolean;
}

/** What a condition says of the variable: which types it leaves, and which of them it names, if any. */
interface Finding {
  leaves(type: Type): boolean;
  readonly named: readonly string[];
}

export class TestedValues {
  readonly #findings = new Map<ts.Identifier, readonly Finding[]>();

  /**
   * `declarationOf`: the declaration of what a name means, where it gives the variable its only value.
   * `isUndefined`: whether the name means the undefined of the language.
   */
  constructor(
    private readonly declarationOf: (name: ts.Identifier) => ts.Declaration | undefined,
    private readonly isUndefined: (name: ts.Identifier) => boolean,
  ) {}

  /** What is left of `value`, all that the variable can be, where `name` reads it. */
  at(name: ts.Identifier, value: Known): Known {
    if (!this.#findings.has(name)) this.#findings.set(name, this.#find(name));
    // The analysis does not always say that a value can be undefined, so the types that a condition names are there.
    return this.#findings
      .get(name)!
      .reduce((left, { leaves, named }) => join(keep(left, leaves), only(...named)), value);
  }

  #find(name: ts.Identifier): Finding[] {
    const declaration = this.declarationOf(name);
    if (!declaration) return [];
    return [...passedBefore(name)]
      .filter(({ condition }) => api.isParameter(declaration) || condition.pos >= declaration.end)
      .flatMap(({ condition, holds }) => this.#told(condition, holds, declaration));
  }

  #told(condition: ts.Expression, holds: boolean, declaration: ts.Declaration): Finding[] {
    const node = skipOuterExpressions(condition);
    const isTested = (operand: ts.Expression): boolean => {
      const name = skipOuterExpressions(operand);
      return api.isIdentifier(name) && this.declarationOf(name) === declaration;
    };
    if (isTested(node)) return [{ leaves: holds ? (type) => !isNullish(type) : canBeFalsy, named: [] }];
    if (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken)
      return this.#told(node.operand, !holds, declaration);
    if (!api.isBinaryExpression(node)) return [];
    const { left, right, operatorToken } = node;
    const { kind } = operatorToken;
    if (kind === (holds ? SyntaxKind.AmpersandAmpersandToken : SyntaxKind.BarBarToken))
      return [left, right].flatMap((each) => this.#told(each, holds, declaration));
    const ofType = typeofComparison(node);
    if (ofType) return isTested(ofType.operand) ? [ofTag(ofType.tag, holds !== ofType.isNegated)] : [];
    const equality = EQUALITIES.get(kind);
    const other = isTested(left) ? right : isTested(right) ? left : undefined;
    const nullish = other && this.#nullish(skipOuterExpressions(other));
    if (!equality || !nullish) return [];
    const isSame = (type: Type): boolean => (equality.isLoose ? isNullish(type) : type === nullish);
    return holds !== equality.isNegated
      ? [{ leaves: isSame, named: equality.isLoose ? ["null", "undefined"] : [nullish] }]
      : [{ leaves: (type) => !isSame(type), named: [] }];
  }

  #nullish(node: ts.Expression): "null" | "undefined" | undefined {
    if (node.kind === SyntaxKind.NullKeyword) return "null";
    const isUndefined = api.isVoidExpression(node) || (api.isIdentifier(node) && this.isUndefined(node));
    return isUndefined ? "undefined" : undefined;
  }
}

const EQUALITIES: ReadonlyMap<ts.SyntaxKind, { readonly isLoose: boolean; readonly isNegated: boolean }> = new Map([
  [SyntaxKind.EqualsEqualsEqualsToken, { isLoose: false, isNegated: false }],
  [SyntaxKind.ExclamationEqualsEqualsToken, { isLoose: false, isNegated: true }],
  [SyntaxKind.EqualsEqualsToken, { isLoose: true, isNegated: false }],
  [SyntaxKind.ExclamationEqualsToken, { isLoose: true, isNegated: true }],
]);

function ofTag(tag: string, holds: boolean): Finding {
  const isSuch = (type: Type): boolean | undefined => {
    const own = typeofOf(type);
    return own === undefined ? undefined : own === tag;
  };
  if (!holds) return { leaves: (type) => isSuch(type) !== true, named: [] };
  return { leaves: (type) => isSuch(type) !== false, named: isPrimitive(tag) ? [tag] : [] };
}

/** The conditions that code around `node`, or a statement before it that would have left, has asked in the same run. */
function* passedBefore(node: ts.Node): Generator<Passed> {
  for (let at = node, { parent } = at; parent && !runsApart(parent); at = parent, { parent } = at) {
    if (api.isIfStatement(parent) && at !== parent.expression)
      yield { condition: parent.expression, holds: at === parent.thenStatement };
    else if (api.isConditionalExpression(parent) && at !== parent.condition)
      yield { condition: parent.condition, holds: at === parent.whenTrue };
    else if (api.isBinaryExpression(parent) && at === parent.right) {
      const { kind } = parent.operatorToken;
      const isAnd = kind === SyntaxKind.AmpersandAmpersandToken;
      if (isAnd || kind === SyntaxKind.BarBarToken) yield { condition: parent.left, holds: isAnd };
    } else if (api.isBlock(parent)) yield* leftBefore(parent.statements, at);
  }
}

/** `if (c) return;` among the statements before `end`. */
function* leftBefore(statements: readonly ts.Node[], end: ts.Node): Generator<Passed> {
  for (const statement of statements) {
    if (statement === end) return;
    if (!api.isIfStatement(statement)) continue;
    const { expression: condition, thenStatement, elseStatement } = statement;
    if (leavesEarly(thenStatement)) yield { condition, holds: false };
    else if (elseStatement && leavesEarly(elseStatement)) yield { condition, holds: true };
  }
}
