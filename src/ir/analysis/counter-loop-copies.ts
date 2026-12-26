// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which `for` loops are worth a second copy, and what the check that chooses between the two compares (#3760, ADR-0023
 * B).
 *
 * A counter without an int32 proof is a Number, which costs little: a small loop that reaches elements or characters by
 * its counter is where it shows, up to twice the time. Only such a loop is emitted twice, and a function gets
 * {@link MAX_COPIED_NODES} of copies at most, so its size does not grow with the number of its loops.
 *
 * The check compares Numbers, and the `length` of the arrays that bound the loop itself, as long as nothing stores into
 * their names while the loop runs. An array's `length` counts only where the loop cannot raise it. A string's is always
 * small enough, and so is that of an array whose `length` no code sets (#8655): a loop that only such names bound keeps
 * one copy, with int32 counters.
 */
import { forEachChild, ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { bindingHeldIn, isInitializedAt, lexicalVariableDeclarationOf } from "./ast-scope.js";
import { CheckedBounds, detectI32LoopVar, greatestInBody, MAX_CHECKED_BOUND, varScopeOf } from "./loop-counter.js";
import { isInside, isStoredTo } from "./loop-shape.js";
import { isBitwiseOperator } from "./operand-admissibility.js";
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";

/** The size of the greatest loop, or nest of loops, that is emitted twice, and of all of them in one function. */
const MAX_LOOP_NODES = 150;
const MAX_COPIED_NODES = 200;

/**
 * What a lowering knows of the value a name has at the loop: a `number` the check can read, any other `scalar`, an array
 * of `numbers`, a `short` value: a string, or an array whose elements are all in memory, or a `dynamic` one. The `length`
 * of a short value always passes (no engine has memory for 2^30 elements).
 */
export type NameKind = "number" | "scalar" | "numbers" | "short" | "dynamic" | undefined;
type KindOf = (name: ts.Identifier) => NameKind;

/** A name that bounds a loop, by its Number or by its `length`. */
export interface CheckedName {
  readonly name: ts.Identifier;
  readonly binding: ts.Node;
  /** The `length` access, when that is the bound. */
  readonly length?: ts.PropertyAccessExpression;
}

/** The check that gives the copy of a loop its int32 counters. Without `bounds` to compare, one copy is enough. */
export interface CounterCheck {
  readonly checked: CheckedBounds;
  readonly bounds: readonly CheckedName[];
}

/** The check in front of `stmt`, for a loop that may be emitted twice and gains an int32 counter by it. */
export function counterCheckOf(stmt: ts.ForStatement, kindOf: KindOf): CounterCheck | undefined {
  if (!isPlanned(stmt) || !reachesElementsByCounter(stmt, kindOf)) return undefined;
  let bounds = boundsOfNest(stmt, kindOf);
  const isArray = (name: ts.Identifier): boolean => kindOf(name) === "numbers";
  if (bounds.some(({ name, length }) => length && isArray(name)) && !keepsLengths(stmt, checkOf(stmt, bounds), kindOf))
    bounds = boundsOfNest(stmt, (name) => (isArray(name) ? undefined : kindOf(name)));
  const checked = checkOf(stmt, bounds);
  if (!gainsCounters(stmt, checked)) return undefined;
  // The `length` of a `short` value is always within the limit, so there is nothing to compare.
  return { checked, bounds: bounds.filter(({ name, length }) => !length || isArray(name)) };
}

function checkOf(stmt: ts.ForStatement, bounds: readonly CheckedName[]): CheckedBounds {
  const bindings = (ofLength: boolean): Set<ts.Node> =>
    new Set(bounds.filter(({ length }) => !!length === ofLength).map(({ binding }) => binding));
  return new CheckedBounds(stmt, bindings(false), bindings(true));
}

/**
 * Whether `checked` proves the counter of `stmt`, and leaves no loop in it that needs a check of its own: that one runs
 * more often, so it is the one to be copied.
 */
function gainsCounters(stmt: ts.ForStatement, checked: CheckedBounds): boolean {
  const needsOwnCheck = (loop: ts.ForStatement): boolean =>
    !detectI32LoopVar(loop, checked) && detectI32LoopVar(loop, checkOf(loop, boundsOfNest(loop))) !== null;
  return detectI32LoopVar(stmt, checked) !== null && !loopsIn(stmt).some(needsOwnCheck);
}

const plans = new WeakMap<ts.Node, readonly ts.ForStatement[]>();

/** Whether `stmt` is worth a copy and has its place in what the function around it may spend. */
function isPlanned(stmt: ts.ForStatement): boolean {
  if (nodesToCopy(stmt) === undefined) return false;
  const scope = varScopeOf(stmt);
  let plan = plans.get(scope);
  if (!plan) plans.set(scope, (plan = planCopies(scope)));
  return plan.some((loop) => isInside(stmt, loop));
}

/** The loops of `scope` that get a copy, outermost first and in the order of the source, until the size is spent. */
function planCopies(scope: ts.Node): readonly ts.ForStatement[] {
  const planned: ts.ForStatement[] = [];
  let left = MAX_COPIED_NODES;
  const visit = (node: ts.Node): void => {
    if (node !== scope && isFunctionScopeBoundary(node)) return;
    const nodes = ts.isForStatement(node) ? nodesToCopy(node) : undefined;
    if (nodes === undefined || nodes > left) {
      forEachChild(node, visit);
      return;
    }
    planned.push(node as ts.ForStatement);
    left -= nodes;
  };
  visit(scope);
  return planned;
}

/** The size of `stmt`, if a copy with int32 counters is possible and pays. */
function nodesToCopy(stmt: ts.ForStatement): number | undefined {
  if (detectI32LoopVar(stmt) || !reachesElementsByCounter(stmt)) return undefined;
  const nodes = copyableNodes(stmt);
  return nodes !== undefined && gainsCounters(stmt, checkOf(stmt, boundsOfNest(stmt))) ? nodes : undefined;
}

/**
 * The number of syntax nodes in `stmt`, unless it is too large to be emitted twice, suspends, or creates something whose
 * identity belongs to its place in the source: a function, a class or the strings array of a tagged template.
 */
function copyableNodes(stmt: ts.ForStatement): number | undefined {
  let nodes = 0;
  const visit = (node: ts.Node): boolean =>
    ++nodes <= MAX_LOOP_NODES &&
    !ts.isFunctionLike(node) &&
    !ts.isClassLike(node) &&
    !ts.isTaggedTemplateExpression(node) &&
    !ts.isAwaitExpression(node) &&
    !ts.isYieldExpression(node) &&
    forEachChild(node, (child) => !visit(child) || undefined) !== true;
  return visit(stmt) ? nodes : undefined;
}

const CHARACTER_READS = new Set(["charCodeAt", "codePointAt", "charAt", "at"]);

/**
 * Whether a counter of `stmt` that has no proof is part of an element's index or a character's. The elements of a dynamic
 * value do not count: the access takes the index as a Number, so an int32 would only be converted back. A plan asks
 * without `kindOf`: it is made at the first loop of a function, where the names of the later ones have no kind yet.
 */
function reachesElementsByCounter(stmt: ts.ForStatement, kindOf?: KindOf): boolean {
  const counters = new Set(loopsIn(stmt).flatMap((loop) => (detectI32LoopVar(loop) ? [] : headNames(loop))));
  const mentions = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && counters.has(node.text)) ||
    forEachChild(node, (child) => mentions(child) || undefined) === true;
  const isDynamic = (receiver: ts.Expression): boolean =>
    ts.isIdentifier(receiver) && !isDeclaredInside(receiver, stmt) && kindOf?.(receiver) === "dynamic";
  const visit = (node: ts.Node): boolean => {
    if (ts.isElementAccessExpression(node) && mentions(node.argumentExpression) && !isDynamic(node.expression))
      return true;
    const isRead =
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      CHARACTER_READS.has(node.expression.name.text) &&
      node.arguments.some(mentions);
    return isRead || forEachChild(node, (child) => visit(child) || undefined) === true;
  };
  return visit(stmt);
}

function headNames({ initializer }: ts.ForStatement): readonly string[] {
  if (!initializer || !ts.isVariableDeclarationList(initializer)) return [];
  return initializer.declarations.flatMap(({ name }) => (ts.isIdentifier(name) ? [name.text] : []));
}

/** `stmt` and the `for` loops in it. */
function loopsIn(stmt: ts.ForStatement): readonly ts.ForStatement[] {
  const loops: ts.ForStatement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isForStatement(node)) loops.push(node);
    forEachChild(node, visit);
  };
  visit(stmt);
  return loops;
}

/** Operators whose operands are all read, in the order of the source: those of a bound that has a range. */
const BOUND_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.PercentToken,
]);

/**
 * What the check in front of `stmt` may compare: the names from outside that bound a loop in it, and each `length` in
 * its own condition. Without `kindOf`, what it may compare if every name has the right kind.
 *
 * The check must not fail where the loop does not. What the loop's own condition reads first, the loop reads at once
 * too. Anything else it may never read, as an inner condition or a branch of `?:`, or only after code has run: that has
 * to be a name with a value, since a `let` may be in its temporal dead zone and an array `undefined`. Code also runs
 * when an operand becomes a Number, and may throw, so only literals, the counter and what the check reads too come first.
 */
function boundsOfNest(stmt: ts.ForStatement, kindOf?: KindOf): readonly CheckedName[] {
  const counters = headNames(stmt);
  const bounds: CheckedName[] = [];
  const isChecked = (name: ts.Identifier, ofLength: boolean): boolean => {
    if (!kindOf) return true;
    const kind = kindOf(name);
    return ofLength ? kind === "numbers" || kind === "short" : kind === "number";
  };
  for (const loop of loopsIn(stmt)) {
    if (!loop.condition || detectI32LoopVar(loop)) continue;
    let isReadFirst = loop === stmt;
    const visit = (expression: ts.Expression): void => {
      const node = skipOuterExpressions(expression);
      if (ts.isBinaryExpression(node)) {
        const { kind } = node.operatorToken;
        if (BOUND_OPERATORS.has(kind) || isBitwiseOperator(kind)) {
          visit(node.left);
          visit(node.right);
          return;
        }
      }
      if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
        visit(node.operand);
        return;
      }
      if (ts.isNumericLiteral(node)) return;
      const length =
        ts.isPropertyAccessExpression(node) && node.name.text === "length" && ts.isIdentifier(node.expression)
          ? node
          : undefined;
      const name = length ? (length.expression as ts.Identifier) : node;
      const binding = ts.isIdentifier(name) ? bindingHeldIn(name, stmt) : undefined;
      if (!ts.isIdentifier(name) || !binding || isInside(binding, stmt) || !isChecked(name, !!length)) {
        isReadFirst &&= ts.isIdentifier(node) && counters.includes(node.text);
        return;
      }
      const isKnown = bounds.some((bound) => bound.binding === binding && !bound.length === !length);
      if (!isKnown && (isReadFirst || (!length && isInitializedAt(binding, stmt)))) {
        bounds.push({ name, binding, length });
      }
    };
    visit(loop.condition);
  }
  return bounds;
}

/** Syntax that runs nothing but its children, besides operators and other punctuation. */
const PLAIN_SYNTAX: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.Block,
  ts.SyntaxKind.VariableStatement,
  ts.SyntaxKind.VariableDeclarationList,
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.ExpressionStatement,
  ts.SyntaxKind.EmptyStatement,
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.BreakStatement,
  ts.SyntaxKind.ContinueStatement,
  ts.SyntaxKind.ReturnStatement,
  ts.SyntaxKind.ParenthesizedExpression,
  ts.SyntaxKind.AsExpression,
  ts.SyntaxKind.NonNullExpression,
  ts.SyntaxKind.PrefixUnaryExpression,
  ts.SyntaxKind.PostfixUnaryExpression,
  ts.SyntaxKind.BinaryExpression,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
]);

/**
 * Whether no array gets a `length` above the checked ones while `stmt` runs. The loop then has no code but its own: only
 * numbers, strings and what it computes from them take part, so no operator calls a method. And it stores elements by a
 * counter alone that stays below {@link MAX_CHECKED_BOUND}, which no store at that index takes a `length` past.
 */
function keepsLengths(stmt: ts.ForStatement, checked: CheckedBounds, kindOf: KindOf): boolean {
  const kindOutside = (node: ts.Expression): NameKind =>
    ts.isIdentifier(node) && !isDeclaredInside(node, stmt) ? kindOf(node) : undefined;
  const hasElements = (receiver: ts.Expression): boolean => {
    const kind = kindOutside(receiver);
    return kind === "numbers" || kind === "short";
  };
  const isStoreByCounter = (index: ts.Expression): boolean => {
    const greatest = ts.isIdentifier(index) ? greatestInBody(index, checked) : undefined;
    return greatest !== undefined && greatest < MAX_CHECKED_BOUND;
  };
  const isPlain = (node: ts.Node): boolean => {
    if (ts.isTypeNode(node)) return true;
    if (ts.isIdentifier(node)) {
      const kind = kindOutside(node);
      return isDeclaredInside(node, stmt) || (kind !== undefined && kind !== "numbers");
    }
    if (ts.isPropertyAccessExpression(node)) {
      return node.name.text === "length" && !node.questionDotToken && !isStoredTo(node) && hasElements(node.expression);
    }
    if (ts.isElementAccessExpression(node)) {
      if (node.questionDotToken || !hasElements(node.expression)) return false;
      return (!isStoredTo(node) || isStoreByCounter(node.argumentExpression)) && isPlain(node.argumentExpression);
    }
    const isPunctuation = node.kind >= ts.SyntaxKind.FirstPunctuation && node.kind <= ts.SyntaxKind.LastPunctuation;
    return (
      (isPunctuation || PLAIN_SYNTAX.has(node.kind)) &&
      forEachChild(node, (child) => !isPlain(child) || undefined) !== true
    );
  };
  return isPlain(stmt);
}

function isDeclaredInside(name: ts.Identifier, stmt: ts.ForStatement): boolean {
  const declaration = lexicalVariableDeclarationOf(name);
  return declaration !== undefined && isInside(declaration, stmt);
}
