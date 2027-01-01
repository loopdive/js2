// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10134) What a variable can be where conditions on it have passed: neither null nor a text at the end of
 * `if (x === null) …; else if (typeof x === "string") …; else x.run()`. Only for variables with one value.
 */
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { EQUALITY_OPERATORS, isUnshadowedUndefined, NEGATED_EQUALITIES } from "../../../shared/ambient-intrinsics.js";
import { ts as api } from "../../../ts-api.js";
import { canBeFalsy, isNullish, isPrimitive, join, keep, type Known, type Type, UNDEFINED } from "./known.js";
import { runsApart } from "./start-up.js";
import type { PriorTests, Tested } from "./tested-names.js";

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

  /**
   * `declarationOf`: the declaration of what a name means, where it gives the variable its only value. `found`: what the
   * flow has found so far.
   */
  constructor(
    private readonly prior: PriorTests,
    private readonly declarationOf: (name: ts.Identifier) => ts.Declaration | undefined,
    private readonly found: {
      valueOf(node: ts.Expression): Known;
      onlyValue(name: ts.Identifier): ts.Expression | undefined;
    },
  ) {}

  /** What is left of `value`, all that the variable can be, where `name` reads it. `tests`: those of `typeof` (#10164). */
  at(name: ts.Identifier, value: Known, tests: readonly Tested[]): Known {
    if (!this.#reads.has(name)) this.#reads.set(name, { findings: this.#find(name), held: new Set(), left: new Set() });
    const read = this.#reads.get(name)!;
    if (read.findings.length === 0 && tests.length === 0) return value;
    const leftOf = (all: Known): Known =>
      keep(
        tests.reduce((known, { within }) => within(name.text, known), all),
        (type) => read.findings.every((leaves) => leaves(type)),
      );
    const left = leftOf(value);
    for (const type of value.types) read.held.add(type);
    for (const type of left.types) read.left.add(type);
    if (!this.hasAll || left.open || read.left.size === read.held.size) return left;
    // The code does not run where the conditions exclude that undefined, too.
    if (leftOf(UNDEFINED).types.size === 0) return left;
    // It runs for that undefined only: it is compiled for what the variable holds.
    if (read.left.size === 0) return value;
    return [...read.left].every(isPrimitive) ? join(left, UNDEFINED) : left;
  }

  #find(name: ts.Identifier): Finding[] {
    const declaration = this.declarationOf(name);
    if (!declaration) return [];
    return [...passedBefore(this.prior, name)]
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
    const other = isTested(left) ? right : isTested(right) ? left : undefined;
    const nullish = other && EQUALITY_OPERATORS.has(kind) && this.#nullishOf(other);
    if (!nullish) return [];
    const isLoose = kind === SyntaxKind.EqualsEqualsToken || kind === SyntaxKind.ExclamationEqualsToken;
    const isEqual = holds !== NEGATED_EQUALITIES.has(kind);
    return [(type) => !nullish.isAll() || (isLoose ? isNullish(type) : type === nullish.type) === isEqual];
  }

  /**
   * (#10941) Null or undefined where the operand or the only value of its name spells it. Whether that is all that the
   * operand can be is for the flow to say, as it goes on: a name is undefined before its statement.
   */
  #nullishOf(operand: ts.Expression): { readonly type: Nullish; isAll(): boolean } | undefined {
    const node = skipOuterExpressions(operand);
    const stored = api.isIdentifier(node) ? this.found.onlyValue(node) : undefined;
    const type = nullishLiteral(stored ? skipOuterExpressions(stored) : node);
    const isAll = (): boolean => {
      if (!stored) return true;
      const { types, open } = this.found.valueOf(node);
      return !open && [...types].every((each) => each === type);
    };
    return type && { type, isAll };
  }
}

type Nullish = "null" | "undefined";

function nullishLiteral(node: ts.Expression): Nullish | undefined {
  if (node.kind === SyntaxKind.NullKeyword) return "null";
  return api.isVoidExpression(node) || isUnshadowedUndefined(node) ? "undefined" : undefined;
}

/** The conditions that code around `node`, or a statement before it that would have left, has asked in the same run. */
function* passedBefore(prior: PriorTests, node: ts.Node): Generator<Passed> {
  for (let at = node, { parent } = at; parent && !runsApart(parent); at = parent, { parent } = at) {
    if (api.isIfStatement(parent) && at !== parent.expression)
      yield { condition: parent.expression, holds: at === parent.thenStatement };
    else if (api.isConditionalExpression(parent) && at !== parent.condition)
      yield { condition: parent.condition, holds: at === parent.whenTrue };
    else if (api.isBinaryExpression(parent) && at === parent.right) {
      const { kind } = parent.operatorToken;
      const isAnd = kind === SyntaxKind.AmpersandAmpersandToken;
      if (isAnd || kind === SyntaxKind.BarBarToken) yield { condition: parent.left, holds: isAnd };
    } else if (api.isBlock(parent)) {
      const { exits, end } = prior.exitsBefore(parent, at);
      for (let i = 0; i < end; i++) yield exits[i]!;
    }
  }
}
