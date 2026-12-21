// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { identifierWritesOf } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { checkerOracleOf, type TypeOracle } from "../../checker/oracle.js";

export interface StaticIntegerRangeContext {
  readonly oracle: Pick<TypeOracle, "variableDeclarationOf">;
}

export interface StaticIntegerRange {
  readonly min: number;
  readonly max: number;
}

export function staticRangeContextOf(source: {
  readonly oracle?: TypeOracle;
  readonly checker?: ts.TypeChecker;
}): StaticIntegerRangeContext | undefined {
  const oracle = source.oracle ?? (source.checker && checkerOracleOf(source.checker));
  return oracle && { oracle };
}

/** Conservative integer range proof for literals, `const` bindings and counted loops. */
export function staticIntegerRange(
  ctx: StaticIntegerRangeContext,
  expression: ts.Expression,
): StaticIntegerRange | undefined {
  return staticIntegerRangeInner(ctx, expression, new Set());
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
  const int32Range = (operand: ts.Expression): StaticIntegerRange | undefined => {
    const range = ctx && staticIntegerRange(ctx, operand);
    return range && range.min >= -(2 ** 31) && range.max < 2 ** 31 ? range : undefined;
  };
  const startsFromInt32 = (operand: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(operand)) return startsFromInt32(operand.expression);
    return ts.isBinaryExpression(operand) && WRAPPING_ARITHMETIC.has(operand.operatorToken.kind)
      ? startsFromInt32(operand.left) && startsFromInt32(operand.right)
      : int32Range(operand) !== undefined;
  };
  const range = int32Range(expression);
  return range && startsFromInt32(expression) ? range : undefined;
}

const WRAPPING_ARITHMETIC: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
]);

function staticIntegerRangeInner(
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
      if (!left || !right) return undefined;
      {
        const min = left.min + right.min;
        const max = left.max + right.max;
        return Number.isSafeInteger(min) && Number.isSafeInteger(max) ? { min, max } : undefined;
      }
    case ts.SyntaxKind.MinusToken:
      if (!left || !right) return undefined;
      {
        const min = left.min - right.max;
        const max = left.max - right.min;
        return Number.isSafeInteger(min) && Number.isSafeInteger(max) ? { min, max } : undefined;
      }
    case ts.SyntaxKind.AsteriskToken:
      if (!left || !right) return undefined;
      {
        const products = [left.min * right.min, left.min * right.max, left.max * right.min, left.max * right.max];
        const min = Math.min(...products);
        const max = Math.max(...products);
        return Number.isSafeInteger(min) && Number.isSafeInteger(max) ? { min, max } : undefined;
      }
    case ts.SyntaxKind.PercentToken:
      if (!left || !right || left.min < 0 || right.min !== right.max || right.min <= 0) return undefined;
      return { min: 0, max: Math.min(left.max, right.min - 1) };
    default:
      return undefined;
  }
}

function constIdentifierRange(
  ctx: StaticIntegerRangeContext,
  identifier: ts.Identifier,
  declaration: ts.VariableDeclaration,
  visiting: Set<ts.VariableDeclaration>,
): StaticIntegerRange | undefined {
  if (!declaration.initializer) return undefined;
  if (!ts.isVariableDeclarationList(declaration.parent) || !(declaration.parent.flags & ts.NodeFlags.Const)) {
    return undefined;
  }
  // Do not fold a lexical binding through its temporal dead zone. Comparing
  // source positions also rejects a later declaration referenced from an
  // earlier const initializer.
  if (identifier.getSourceFile() !== declaration.getSourceFile() || identifier.getStart() <= declaration.getEnd()) {
    return undefined;
  }
  return staticIntegerRangeInner(ctx, declaration.initializer, visiting);
}

/** `for (counter = start; counter < bound; counter += step)`, whose counter only the header writes. */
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
  if (!loop || !isWithin(identifier, loop.statement)) return undefined;
  const counted = countedLoopOf(ctx, declaration, loop, visiting);
  if (!counted) return undefined;
  const max = counted.bound.max - 1;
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

function isWithin(node: ts.Node, ancestor: ts.Node): boolean {
  return ts.findAncestor(node, (current) => current === ancestor) !== undefined;
}

/**
 * Something besides the header may store into the counter while the loop runs: the body, or a function it calls. Only
 * a `var` is in scope of a function outside the loop.
 */
function isWrittenDuring(
  ctx: StaticIntegerRangeContext,
  loop: ts.ForStatement,
  counter: ts.VariableDeclaration,
): boolean {
  const isLexical = (counter.parent.flags & ts.NodeFlags.BlockScoped) !== 0;
  const writes = (node: ts.Node): boolean =>
    identifierWritesOf(node).some(({ target }) => ctx.oracle.variableDeclarationOf(target) === counter) ||
    forEachChild(node, writes) === true;
  const functionWrites = (node: ts.Node): boolean =>
    ts.isFunctionLike(node) ? writes(node) : forEachChild(node, functionWrites) === true;
  const scope = isLexical ? loop : (ts.findAncestor(counter, ts.isFunctionLike) ?? counter.getSourceFile());
  return writes(loop.statement) || forEachChild(scope, functionWrites) === true;
}

/** What one run of the loop's incrementor adds to the counter. */
function counterStep(
  ctx: StaticIntegerRangeContext,
  expression: ts.Expression,
  counter: ts.VariableDeclaration,
  visiting: Set<ts.VariableDeclaration>,
): StaticIntegerRange | undefined {
  const isCounter = (node: ts.Expression): boolean =>
    ts.isIdentifier(node) && ctx.oracle.variableDeclarationOf(node) === counter;
  if (ts.isPostfixUnaryExpression(expression) || ts.isPrefixUnaryExpression(expression)) {
    const isIncrement = expression.operator === ts.SyntaxKind.PlusPlusToken && isCounter(expression.operand);
    return isIncrement ? { min: 1, max: 1 } : undefined;
  }
  if (!ts.isBinaryExpression(expression) || !isCounter(expression.left)) return undefined;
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
