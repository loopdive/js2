// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10134) What a variable can be where conditions on it have passed: neither null nor a text at the end of
 * `if (x === null) …; else if (typeof x === "string") …; else x.run()`. Only for variables with one value.
 */
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { EQUALITY_OPERATORS, isUnshadowedUndefined, NEGATED_EQUALITIES } from "../../../shared/ambient-intrinsics.js";
import { typeofComparison } from "../../../shared/typeof-comparison.js";
import { ts as api } from "../../../ts-api.js";
import { leavesEarly } from "../../control-flow/jumps.js";
import { typeofOf } from "./conditions.js";
import { canBeFalsy, isNullish, isPrimitive, join, keep, type Known, type Type, UNDEFINED } from "./known.js";
import { runsApart } from "./start-up.js";

const { SyntaxKind } = api;

/** A condition that code at some place runs behind, and what it gave. */
interface Passed {
  readonly condition: ts.Expression;
  readonly holds: boolean;
}

/** Which types a condition leaves the variable. */
type Finding = (type: Type) => boolean;

/** A read of the variable: what the conditions before it say, and over all calls what the variable holds and is left. */
interface Read {
  readonly findings: readonly Finding[];
  readonly held: Set<Type>;
  readonly left: Set<Type>;
}

export class TestedValues {
  readonly #reads = new Map<ts.Identifier, Read>();
  /**
   * Whether the flow has found all values, apart from an undefined that it does not know of. Before, a condition may
   * leave nothing only because what it leaves is still to come.
   */
  hasAll = false;

  /** `declarationOf`: the declaration of what a name means, where it gives the variable its only value. */
  constructor(private readonly declarationOf: (name: ts.Identifier) => ts.Declaration | undefined) {}

  /** What is left of `value`, all that the variable can be, where `name` reads it. */
  at(name: ts.Identifier, value: Known): Known {
    if (!this.#reads.has(name)) this.#reads.set(name, { findings: this.#find(name), held: new Set(), left: new Set() });
    const read = this.#reads.get(name)!;
    if (read.findings.length === 0) return value;
    const isLeft = (type: Type): boolean => read.findings.every((leaves) => leaves(type));
    const left = keep(value, isLeft);
    for (const type of value.types) read.held.add(type);
    for (const type of left.types) read.left.add(type);
    if (!this.hasAll || left.open || read.left.size === read.held.size) return left;
    // The code does not run, or for that undefined only: it is compiled for what the variable holds.
    if (read.left.size === 0) return value;
    return isLeft("undefined") && [...read.left].every(isPrimitive) ? join(left, UNDEFINED) : left;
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
    if (isTested(node)) return [holds ? (type) => !isNullish(type) : canBeFalsy];
    if (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken)
      return this.#told(node.operand, !holds, declaration);
    if (!api.isBinaryExpression(node)) return [];
    const { left, right, operatorToken } = node;
    const { kind } = operatorToken;
    if (kind === (holds ? SyntaxKind.AmpersandAmpersandToken : SyntaxKind.BarBarToken))
      return [left, right].flatMap((each) => this.#told(each, holds, declaration));
    const ofType = typeofComparison(node);
    if (ofType) return isTested(ofType.operand) ? [ofTag(ofType.tag, holds !== ofType.isNegated)] : [];
    const other = isTested(left) ? right : isTested(right) ? left : undefined;
    const nullish = other && EQUALITY_OPERATORS.has(kind) && nullishOf(skipOuterExpressions(other));
    if (!nullish) return [];
    const isLoose = kind === SyntaxKind.EqualsEqualsToken || kind === SyntaxKind.ExclamationEqualsToken;
    const isEqual = holds !== NEGATED_EQUALITIES.has(kind);
    return [(type) => (isLoose ? isNullish(type) : type === nullish) === isEqual];
  }
}

function nullishOf(node: ts.Expression): "null" | "undefined" | undefined {
  if (node.kind === SyntaxKind.NullKeyword) return "null";
  return api.isVoidExpression(node) || isUnshadowedUndefined(node) ? "undefined" : undefined;
}

/** `typeof` does not tell for an object that is only known by a name, which each such condition leaves. */
const ofTag =
  (tag: string, holds: boolean): Finding =>
  (type) => {
    const own = typeofOf(type);
    return own === undefined || (own === tag) === holds;
  };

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
