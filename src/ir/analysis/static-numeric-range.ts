// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  directlyWrittenIdentifier,
  hasDynamicScope,
  identifierWritesOf,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { isConstantDeclarationList } from "../../shared/var-declaration-lists.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { TypeOracle } from "../../checker/oracle.js";
import { checkerOracleOf } from "../modules/module-bindings.js";
import {
  addRanges,
  int32Range,
  multiplyRanges,
  safeRange,
  subtractRanges,
  type IntegerRange,
} from "./integer-range.js";
import { jsBitwiseBinop } from "./operand-admissibility.js";
import { bitwiseRange } from "./operator-ranges.js";

export interface StaticIntegerRangeContext {
  readonly oracle: Pick<TypeOracle, "variableDeclarationOf">;
  /** Every read of the variable, which need not be a `const`, finds the value of its initializer or throws. */
  readonly keepsInitializer?: (declaration: ts.VariableDeclaration) => boolean;
  /** The range of an expression this proof has none for. Its value may be a fraction, and so may one computed from it. */
  readonly otherRange?: (expression: ts.Expression) => StaticIntegerRange | undefined;
  /** The answers so far, `null` for no range. Without them `a ^ b ^ c …` and `const b = a + a` ask twice per level. */
  readonly known?: WeakMap<ts.Expression, StaticIntegerRange | null>;
}

export type StaticIntegerRange = IntegerRange;

export function staticRangeContextOf(source: {
  readonly oracle?: TypeOracle;
  readonly checker?: ts.TypeChecker;
}): StaticIntegerRangeContext | undefined {
  const oracle = source.oracle ?? (source.checker && checkerOracleOf(source.checker));
  return oracle && { oracle };
}

/** Conservative integer range proof for literals, constant variables, counted loops and what bitwise operators answer. */
export function staticIntegerRange(
  ctx: StaticIntegerRangeContext | undefined,
  expression: ts.Expression,
): StaticIntegerRange | undefined {
  return ctx && staticIntegerRangeInner(ctx, expression, new Set());
}

/** The one integer that `expression` is, if nothing is lost by not evaluating it: `f() & 0` calls `f`. */
export function staticIntegerConstant(
  ctx: StaticIntegerRangeContext | undefined,
  expression: ts.Expression,
): number | undefined {
  const isKnown = (part: ts.Expression): boolean => {
    const node = skipOuterExpressions(part);
    if (!staticIntegerRange(ctx, node)) return false;
    if (ts.isPrefixUnaryExpression(node)) return isKnown(node.operand);
    return !ts.isBinaryExpression(node) || (isKnown(node.left) && isKnown(node.right));
  };
  const range = staticIntegerRange(ctx, expression);
  return range && range.min === range.max && isKnown(expression) ? range.min : undefined;
}

/**
 * (#8382) The range of `expression` when i32 `+`, `-` and `*` compute its JS number: the value is an int32, no step
 * leaves the integers f64 represents, and every operand the arithmetic starts from is an int32 too. The steps between
 * may wrap, because wrapping keeps the value modulo 2^32. An operand is what `emitI32PureExpr` lowers as one: it looks
 * through parentheses only.
 */
export function int32ExactRange(
  ctx: StaticIntegerRangeContext | undefined,
  expression: ts.Expression,
): StaticIntegerRange | undefined {
  const startsFromInt32 = (operand: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(operand)) return startsFromInt32(operand.expression);
    return ts.isBinaryExpression(operand) && WRAPPING_ARITHMETIC.has(operand.operatorToken.kind)
      ? startsFromInt32(operand.left) && startsFromInt32(operand.right)
      : int32Range(staticIntegerRange(ctx, operand)) !== undefined;
  };
  const range = int32Range(staticIntegerRange(ctx, expression));
  return range && startsFromInt32(expression) ? range : undefined;
}

const WRAPPING_ARITHMETIC: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
]);

/**
 * What declarations have been found to hold, for everyone who asks with the same facts: `keepsInitializer`, which is
 * about the program of one oracle, or that oracle. Some oracles outlive programs.
 */
interface KnownRanges {
  readonly constants: WeakMap<ts.VariableDeclaration, StaticIntegerRange | undefined>;
  readonly loops: WeakMap<ts.VariableDeclaration, CountedLoop | undefined>;
}

const knownRanges = new WeakMap<object, KnownRanges>();

function knownRangesOf({ oracle, keepsInitializer }: StaticIntegerRangeContext): KnownRanges {
  const facts = keepsInitializer ?? oracle;
  let known = knownRanges.get(facts);
  if (!known) knownRanges.set(facts, (known = { constants: new WeakMap(), loops: new WeakMap() }));
  return known;
}

/**
 * The answer for `declaration`, computed once. One found while its own computation is open further out stands too: it
 * may be missing where another first question would have found a range, but it is never wrong.
 */
function once<Answer>(
  answers: WeakMap<ts.VariableDeclaration, Answer>,
  declaration: ts.VariableDeclaration,
  compute: () => Answer,
): Answer {
  if (!answers.has(declaration)) answers.set(declaration, compute());
  return answers.get(declaration)!;
}

/** How deep a proof goes, through names too: a chain of a thousand constants would use up the stack. */
const MAX_DEPTH = 500;
let depth = 0;

function staticIntegerRangeInner(
  ctx: StaticIntegerRangeContext,
  expression: ts.Expression,
  visiting: Set<ts.VariableDeclaration>,
): StaticIntegerRange | undefined {
  let range = ctx.known?.get(expression);
  if (range === undefined) {
    if (depth === MAX_DEPTH) return undefined;
    depth++;
    try {
      range = provenIntegerRange(ctx, expression, visiting) ?? ctx.otherRange?.(expression) ?? null;
    } finally {
      depth--;
    }
    ctx.known?.set(expression, range);
  }
  return range ?? undefined;
}

function provenIntegerRange(
  ctx: StaticIntegerRangeContext,
  expression: ts.Expression,
  visiting: Set<ts.VariableDeclaration>,
): StaticIntegerRange | undefined {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  if (ts.isNumericLiteral(current)) {
    const value = Number(current.text);
    return Number.isSafeInteger(value) ? { min: value, max: value } : undefined;
  }
  if (ts.isPrefixUnaryExpression(current) && current.operator === ts.SyntaxKind.MinusToken) {
    const inner = staticIntegerRangeInner(ctx, current.operand, visiting);
    return inner ? { min: -inner.max, max: -inner.min } : undefined;
  }
  if (ts.isIdentifier(current)) {
    const declaration = ctx.oracle.variableDeclarationOf(current);
    if (!declaration || visiting.has(declaration)) return undefined;
    visiting.add(declaration);
    try {
      return (
        countedLoopIdentifierRange(ctx, current, declaration, visiting) ??
        constIdentifierRange(ctx, current, declaration, visiting)
      );
    } finally {
      visiting.delete(declaration);
    }
  }
  if (!ts.isBinaryExpression(current)) return undefined;
  const left = staticIntegerRangeInner(ctx, current.left, visiting);
  const right = staticIntegerRangeInner(ctx, current.right, visiting);
  switch (current.operatorToken.kind) {
    case ts.SyntaxKind.PlusToken:
      return safeRange(left && right && addRanges(left, right));
    case ts.SyntaxKind.MinusToken:
      return safeRange(left && right && subtractRanges(left, right));
    case ts.SyntaxKind.AsteriskToken:
      return safeRange(left && right && multiplyRanges(left, right));
    case ts.SyntaxKind.PercentToken:
      if (!left || !right || left.min < 0 || right.min !== right.max || right.min <= 0) return undefined;
      return { min: 0, max: Math.min(left.max, ctx.otherRange ? right.min : right.min - 1) };
    default:
      // One operand must be a known Number: two BigInts make a BigInt.
      return (left ?? right) && bitwiseRange(jsBitwiseBinop(current.operatorToken.kind), left, right);
  }
}

function constIdentifierRange(
  ctx: StaticIntegerRangeContext,
  identifier: ts.Identifier,
  declaration: ts.VariableDeclaration,
  visiting: Set<ts.VariableDeclaration>,
): StaticIntegerRange | undefined {
  if (!declaration.initializer) return undefined;
  // Do not fold a lexical binding through its temporal dead zone. Comparing
  // source positions also rejects a later declaration referenced from an
  // earlier initializer.
  if (identifier.getSourceFile() !== declaration.getSourceFile() || identifier.getStart() <= declaration.getEnd()) {
    return undefined;
  }
  const { initializer } = declaration;
  return once(knownRangesOf(ctx).constants, declaration, () =>
    isConstantDeclarationList(declaration.parent as ts.VariableDeclarationList) || ctx.keepsInitializer?.(declaration)
      ? staticIntegerRangeInner(ctx, initializer, visiting)
      : undefined,
  );
}

/** `for (counter = start; counter < bound; counter += step)`, into whose counter nothing else stores while it runs. */
interface CountedLoop {
  readonly start: StaticIntegerRange;
  readonly bound: StaticIntegerRange;
  readonly step: StaticIntegerRange;
}

function countedLoopOf(
  ctx: StaticIntegerRangeContext,
  counter: ts.VariableDeclaration,
  loop: ts.ForStatement,
  visiting: Set<ts.VariableDeclaration>,
): CountedLoop | undefined {
  return once(knownRangesOf(ctx).loops, counter, () => readCountedLoop(ctx, counter, loop, visiting));
}

function readCountedLoop(
  ctx: StaticIntegerRangeContext,
  counter: ts.VariableDeclaration,
  loop: ts.ForStatement,
  visiting: Set<ts.VariableDeclaration>,
): CountedLoop | undefined {
  const { condition, incrementor } = loop;
  if (!counter.initializer || !condition || !ts.isBinaryExpression(condition) || !incrementor) return undefined;
  const inclusive = condition.operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken;
  if (!inclusive && condition.operatorToken.kind !== ts.SyntaxKind.LessThanToken) return undefined;
  const start = staticIntegerRangeInner(ctx, counter.initializer, visiting);
  if (!start || !boundsCounter(ctx, condition.left, counter, start)) return undefined;
  const limit = staticIntegerRangeInner(ctx, condition.right, visiting);
  const step = counterStep(ctx, incrementor, counter, visiting);
  if (!limit || !step || step.min <= 0 || isWrittenDuring(ctx, loop, counter)) return undefined;
  return { start, step, bound: inclusive ? { min: limit.min + 1, max: limit.max + 1 } : limit };
}

function isLexical(declaration: ts.VariableDeclaration): boolean {
  return (declaration.parent.flags & ts.NodeFlags.BlockScoped) !== 0;
}

/** The loop whose header declares the variable. */
function loopOfCounter(declaration: ts.VariableDeclaration): ts.ForStatement | undefined {
  const list = declaration.parent;
  return ts.isVariableDeclarationList(list) && ts.isForStatement(list.parent) ? list.parent : undefined;
}

/**
 * The values of a loop counter in its loop's body: it starts at `start`, only grows, and the condition held when the
 * iteration began. Outside the body it may have passed the bound, and a `var` may hold anything.
 */
function countedLoopIdentifierRange(
  ctx: StaticIntegerRangeContext,
  identifier: ts.Identifier,
  declaration: ts.VariableDeclaration,
  visiting: Set<ts.VariableDeclaration>,
): StaticIntegerRange | undefined {
  const loop = loopOfCounter(declaration);
  if (!loop || !runsInBody(identifier, loop, declaration)) return undefined;
  const counted = countedLoopOf(ctx, declaration, loop, visiting);
  if (!counted) return undefined;
  // With `otherRange` only a range of one value is certainly an integer. A counter with a fraction ends below the bound.
  const isWhole = !ctx.otherRange || [counted.start, counted.step].every(({ min, max }) => min === max);
  const max = isWhole ? counted.bound.max - 1 : counted.bound.max;
  return counted.start.min <= max ? { min: counted.start.min, max } : undefined;
}

/** How often the body of a loop that ends normally runs at least, if no `break` or `continue` leaves it. */
export function leastIterations(ctx: StaticIntegerRangeContext, loop: ts.ForStatement): number {
  const { condition } = loop;
  // `i * i < bound` bounds the counter, but does not say how far it gets.
  if (!condition || !ts.isBinaryExpression(condition) || !ts.isIdentifier(condition.left)) return 0;
  const counter = ctx.oracle.variableDeclarationOf(condition.left);
  if (!counter || loopOfCounter(counter) !== loop) return 0;
  const counted = countedLoopOf(ctx, counter, loop, new Set([counter]));
  return counted ? Math.max(0, Math.ceil((counted.bound.min - counted.start.max) / counted.step.max)) : 0;
}

/** `compared < bound` bounds the counter too: it is the counter, or its square, which is no smaller. */
function boundsCounter(
  ctx: StaticIntegerRangeContext,
  compared: ts.Expression,
  declaration: ts.VariableDeclaration,
  start: StaticIntegerRange,
): boolean {
  const isCounter = (expression: ts.Expression): boolean =>
    ts.isIdentifier(expression) && ctx.oracle.variableDeclarationOf(expression) === declaration;
  return (
    isCounter(compared) ||
    (start.min >= 0 &&
      ts.isBinaryExpression(compared) &&
      compared.operatorToken.kind === ts.SyntaxKind.AsteriskToken &&
      isCounter(compared.left) &&
      isCounter(compared.right))
  );
}

/** The body of a function or a field of a class: it runs when it is called, not where it stands. */
export function isDeferred(node: ts.Node): boolean {
  return ts.isFunctionLike(node) || ts.isClassLike(node);
}

/**
 * The node sees the counter of an iteration. A function in the body may be called after the loop: it has captured the
 * iteration's own `let`, but the one `var` of the function, which holds the exit value by then or a later store.
 */
function runsInBody(node: ts.Node, loop: ts.ForStatement, counter: ts.VariableDeclaration): boolean {
  const leaves = isLexical(counter) ? () => false : isDeferred;
  return ts.findAncestor(node, (at) => (leaves(at) ? "quit" : at === loop.statement)) !== undefined;
}

/**
 * Something besides the incrementor may store into the counter while the loop runs: the body, another declarator of
 * the header, or a function one of them calls. Only a `var` is in scope of a function outside the loop.
 */
function isWrittenDuring(
  ctx: StaticIntegerRangeContext,
  loop: ts.ForStatement,
  counter: ts.VariableDeclaration,
): boolean {
  const writes = (node: ts.Node): boolean =>
    identifierWritesOf(node).some(({ target }) => ctx.oracle.variableDeclarationOf(target) === counter) ||
    forEachChild(node, writes) === true;
  const deferredWrites = (node: ts.Node): boolean =>
    isDeferred(node) ? writes(node) : forEachChild(node, deferredWrites) === true;
  const scope = isLexical(counter) ? loop : (ts.findAncestor(counter, ts.isFunctionLike) ?? counter.getSourceFile());
  const header = (counter.parent as ts.VariableDeclarationList).declarations;
  return (
    hasDynamicScope(scope) ||
    writes(loop.statement) ||
    header.some((other) => other !== counter && writes(other)) ||
    forEachChild(scope, deferredWrites) === true
  );
}

/** What one run of the loop's incrementor adds to the counter. */
function counterStep(
  ctx: StaticIntegerRangeContext,
  expression: ts.Expression,
  counter: ts.VariableDeclaration,
  visiting: Set<ts.VariableDeclaration>,
): StaticIntegerRange | undefined {
  const isCounter = (node: ts.Expression | undefined): boolean =>
    node !== undefined && ts.isIdentifier(node) && ctx.oracle.variableDeclarationOf(node) === counter;
  if (!isCounter(directlyWrittenIdentifier(expression))) return undefined;
  if (ts.isPostfixUnaryExpression(expression) || ts.isPrefixUnaryExpression(expression))
    return expression.operator === ts.SyntaxKind.PlusPlusToken ? { min: 1, max: 1 } : undefined;
  if (!ts.isBinaryExpression(expression)) return undefined;
  if (expression.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)
    return staticIntegerRangeInner(ctx, expression.right, visiting);
  const sum = expression.right;
  const isSum =
    expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isBinaryExpression(sum) &&
    sum.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    isCounter(sum.left);
  return isSum ? staticIntegerRangeInner(ctx, sum.right, visiting) : undefined;
}
