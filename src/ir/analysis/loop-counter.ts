// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which `for` counters always hold an int32, and may therefore live in an `i32` slot (#3760).
 *
 * The proof has three parts, and a counter that misses one of them stays a Number:
 *
 *   - the head starts it at an int32 literal and steps it by an integer literal;
 *   - the condition bounds it by a value whose range is known, so that the last value it lets through still fits
 *     after one more step;
 *   - every other store into it is a step or an int32 constant the same bound has room for.
 *
 * An unknown bound (`i < n`) proves nothing: the counter passes 2^31 when `n` does. Pure AST: the bindings are
 * resolved lexically, so callers without a checker can ask.
 */
import {
  hasDynamicScope,
  identifierWritesOf,
  isNonReferenceName,
  isStoreTarget,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { sourceMayPatchPrototype, sourceNamesReflectiveRoute } from "../../shared/intrinsic-prototype-writes.js";
import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import type { NumberRelation } from "../../shared/contracts/number-comparisons.js";
import { forEachChild, ts } from "../../ts-api.js";
import { bindingOf, bindsBelow, lexicalVariableDeclarationOf, namesakesOf, unwrittenBindingOf } from "./ast-scope.js";
import { fitsInt32, I32_MAX, I32_MIN, lastCounterValue, mirroredRelation } from "./counter-bounds.js";
import { isInside, isStoredTo } from "./loop-shape.js";
import { isBitwiseOperator } from "./operand-admissibility.js";
import { staticIntegerRange, type StaticIntegerRange, type StaticIntegerRangeContext } from "./static-numeric-range.js";
import { isFunctionScopeBoundary, opensVarScope } from "../../shared/var-scopes.js";

/** The greatest bound a check lets through. No JS engine has a longer string, but an array may claim any `length`. */
export const MAX_CHECKED_BOUND = 2 ** 30;

/** A proven counter: its start, its step, and the least and greatest value it ever holds. */
export interface I32LoopVar extends StaticIntegerRange {
  readonly name: string;
  readonly initValue: number;
  readonly step: number;
}

/**
 * What a proof may use besides the source: the bounds of `loop` that the code before it has compared with
 * {@link MAX_CHECKED_BOUND} (`Math.abs(n) <= 2 ** 30`). `declarations` are the names of Numbers, `lengths` those whose
 * `length` was compared. Nothing stores into them while `loop` runs, so all of this holds inside it.
 */
export class CheckedBounds {
  readonly counters = new WeakMap<ts.ForStatement, I32LoopVar | null>();
  readonly ranges: StaticIntegerRangeContext;
  private readonly initial = new WeakMap<ts.Node, StaticIntegerRange | null>();

  constructor(
    readonly loop?: ts.ForStatement,
    readonly declarations: ReadonlySet<ts.Node> = new Set(),
    readonly lengths: ReadonlySet<ts.Node> = new Set(),
  ) {
    this.ranges = {
      oracle: {
        variableDeclarationOf: (node) => (ts.isIdentifier(node) ? lexicalVariableDeclarationOf(node) : undefined),
      },
      otherRange: (expression) => this.rangeOf(skipOuterExpressions(expression)),
      known: new WeakMap(),
    };
  }

  private rangeOf(expression: ts.Expression): StaticIntegerRange | undefined {
    if (ts.isPropertyAccessExpression(expression)) {
      const { expression: receiver, name } = expression;
      const isShort = name.text === "length" && ts.isIdentifier(receiver) && this.hasShortLength(receiver);
      return isShort ? { min: 0, max: MAX_CHECKED_BOUND } : undefined;
    }
    if (ts.isBinaryExpression(expression)) return bitwiseRange(expression, this.ranges);
    if (!ts.isIdentifier(expression)) return undefined;
    if (this.wasChecked(expression, this.declarations)) return { min: -MAX_CHECKED_BOUND, max: MAX_CHECKED_BOUND };
    const binding = unwrittenBindingOf(expression);
    return binding ? this.initialRangeOf(binding) : loopVarRangeOf(expression, this);
  }

  private hasShortLength(receiver: ts.Identifier): boolean {
    if (this.wasChecked(receiver, this.lengths)) return true;
    const unwritten = unwrittenBindingOf(receiver);
    return isDeclaredString(bindingOf(receiver), unwritten !== undefined) || isFilledArray(receiver, unwritten);
  }

  private wasChecked(name: ts.Identifier, checked: ReadonlySet<ts.Node>): boolean {
    const binding = checked.size > 0 && this.loop && isInside(name, this.loop) ? bindingOf(name) : undefined;
    return binding !== undefined && checked.has(binding);
  }

  /** The range of the one value a never written `let` has: reading it earlier throws. */
  private initialRangeOf(binding: ts.Node): StaticIntegerRange | undefined {
    const list = binding.parent;
    if (!ts.isVariableDeclaration(binding) || !binding.initializer) return undefined;
    if (!ts.isVariableDeclarationList(list) || isVarDeclarationList(list)) return undefined;
    let range = this.initial.get(binding);
    if (range === undefined) {
      this.initial.set(binding, null); // what an initializer that reads the name itself sees
      this.initial.set(binding, (range = staticIntegerRange(this.ranges, binding.initializer) ?? null));
    }
    return range ?? undefined;
  }
}

/** Whether the source says that `binding` is a string: by its type, or by the literal in one that is never written. */
function isDeclaredString(binding: ts.Node | undefined, isUnwritten: boolean): boolean {
  if (!binding || !(ts.isParameter(binding) || ts.isVariableDeclaration(binding))) return false;
  if (binding.type) return binding.type.kind === ts.SyntaxKind.StringKeyword;
  const value = ts.isVariableDeclaration(binding) && isUnwritten ? binding.initializer : undefined;
  return !!value && (ts.isStringLiteralLike(value) || ts.isTemplateExpression(value));
}

const filledArrays = new WeakMap<ts.Node, boolean>();

/**
 * Whether `name`, bound by `binding`, holds an array whose every element was written out or pushed: it starts as a
 * literal and is only read and pushed to. No engine has memory for 2^30 elements. Any other use may set its `length`,
 * and so may a `push` or a getter the file puts on a prototype.
 */
function isFilledArray(name: ts.Identifier, binding: ts.Node | undefined): boolean {
  if (!binding || !ts.isVariableDeclaration(binding) || !binding.initializer) return false;
  let answer = filledArrays.get(binding);
  if (answer === undefined) {
    const start = skipOuterExpressions(binding.initializer);
    answer =
      ts.isArrayLiteralExpression(start) &&
      !start.elements.some(ts.isSpreadElement) &&
      !mayPatchArrays(name.getSourceFile()) &&
      namesakesOf(name)?.every((use) => isNonReferenceName(use) || isReadOrPush(use)) === true;
    filledArrays.set(binding, answer);
  }
  return answer;
}

function mayPatchArrays(file: ts.SourceFile): boolean {
  const mayPatch = sourceMayPatchPrototype(file, "Array") || sourceMayPatchPrototype(file, "Object");
  return mayPatch || sourceNamesReflectiveRoute(file);
}

/** `a[i]` or `a.length` that is not stored to, or a call of `a.push`. The function `a[i]()` calls has `a` as `this`. */
function isReadOrPush(array: ts.Identifier): boolean {
  const { parent } = array;
  if (ts.isElementAccessExpression(parent)) {
    let user: ts.Node = parent.parent;
    while (ts.isExpression(user) && skipOuterExpressions(user) === parent) user = user.parent;
    const called = ts.isCallExpression(user)
      ? user.expression
      : ts.isTaggedTemplateExpression(user)
        ? user.tag
        : parent.argumentExpression;
    return parent.expression === array && !isStoreTarget(parent) && skipOuterExpressions(called) !== parent;
  }
  if (!ts.isPropertyAccessExpression(parent) || parent.expression !== array) return false;
  if (parent.name.text === "length") return !isStoreTarget(parent);
  return parent.name.text === "push" && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
}

/** The range of a bitwise operation. One operand must be a known Number: two BigInts make a BigInt. */
function bitwiseRange(
  { left, operatorToken: { kind }, right }: ts.BinaryExpression,
  ranges: StaticIntegerRangeContext,
): StaticIntegerRange | undefined {
  if (!isBitwiseOperator(kind)) return undefined;
  if (!staticIntegerRange(ranges, right) && !staticIntegerRange(ranges, left)) return undefined;
  const shift = integerLiteral(right) ?? 0;
  if (kind === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken) return { min: 0, max: -1 >>> shift };
  if (kind === ts.SyntaxKind.GreaterThanGreaterThanToken) return { min: I32_MIN >> shift, max: I32_MAX >> shift };
  return { min: I32_MIN, max: I32_MAX };
}

/** Also what holds in the copy of a loop that runs when its check fails. */
export const NOTHING_CHECKED = new CheckedBounds();

/** The counter of `stmt`, if it always holds an int32. */
export function detectI32LoopVar(stmt: ts.ForStatement, checked = NOTHING_CHECKED): I32LoopVar | null {
  const list = stmt.initializer;
  if (!list || !ts.isVariableDeclarationList(list)) return null;
  if (!isVarDeclarationList(list) || isConfinedVarCounter(stmt)) return counterInLoop(stmt, checked);
  const counter = counterInLoop(stmt, NOTHING_CHECKED);
  return counter && varScopeKeepsInt32(varScopeOf(stmt), counter.name) ? counter : null;
}

/** Whether `identifier` reads the counter of an enclosing loop that {@link detectI32LoopVar} accepts. */
export function isI32LoopVarRead(identifier: ts.Identifier, checked = NOTHING_CHECKED): boolean {
  return loopVarRangeOf(identifier, checked) !== undefined;
}

function loopVarRangeOf(identifier: ts.Identifier, checked: CheckedBounds): I32LoopVar | undefined {
  const list = lexicalVariableDeclarationOf(identifier)?.parent;
  return list && ts.isForStatement(list.parent) ? (counterInLoop(list.parent, checked) ?? undefined) : undefined;
}

/** The greatest value `identifier` has in the body of the loop whose counter it is, if that one has a proof. */
export function greatestInBody(identifier: ts.Identifier, checked: CheckedBounds): number | undefined {
  const counter = loopVarRangeOf(identifier, checked);
  return counter && counter.max - Math.max(counter.step, 0);
}

/**
 * Whether `access` reads an element at an integer: a `for` counter that is one without a bound too, or a sum, difference
 * or product of such counters and integer literals.
 */
export function readsAtInteger(access: ts.ElementAccessExpression): boolean {
  return !isStoredTo(access) && magnitudeOfCounters(access.argumentExpression) < Infinity;
}

/** No counter of {@link holdsInteger} gets further: from 2^107 on, adding 2^53 changes nothing. */
const GREATEST_COUNTER = 2 ** 108;

/**
 * How far from 0 an integer computed from counters and literals may be. Infinity, or NaN, when it may leave the finite
 * Numbers, where `x - x` is NaN and no integer, and for any other expression.
 */
function magnitudeOfCounters(expression: ts.Expression): number {
  const value = skipOuterExpressions(expression);
  if (ts.isNumericLiteral(value)) return integerLiteral(value) ?? Infinity;
  if (ts.isBinaryExpression(value)) {
    const { left, operatorToken, right } = value;
    const { kind } = operatorToken;
    if (kind === ts.SyntaxKind.AsteriskToken) return magnitudeOfCounters(left) * magnitudeOfCounters(right);
    const isSum = kind === ts.SyntaxKind.PlusToken || kind === ts.SyntaxKind.MinusToken;
    return isSum ? magnitudeOfCounters(left) + magnitudeOfCounters(right) : Infinity;
  }
  const loop = ts.isIdentifier(value) ? lexicalVariableDeclarationOf(value)?.parent.parent : undefined;
  return !!loop && ts.isForStatement(loop) && holdsInteger(loop) ? GREATEST_COUNTER : Infinity;
}

const integerCounters = new WeakMap<ts.ForStatement, boolean>();

/** Whether the counter of `loop` starts at an integer and changes by integers alone, however great it gets. */
function holdsInteger(loop: ts.ForStatement): boolean {
  let answer = integerCounters.get(loop);
  if (answer === undefined) {
    const name = counterStart(loop.initializer)?.name;
    answer = !!name && !!loop.incrementor && !!counterStep(loop.incrementor, name) && !!storesInLoop(loop, name);
    integerCounters.set(loop, answer);
  }
  return answer;
}

/** The proof as far as the loop's own head, condition and body go. */
function counterInLoop(stmt: ts.ForStatement, checked: CheckedBounds): I32LoopVar | null {
  const { counters, ranges } = checked;
  let counter = counters.get(stmt);
  if (counter === undefined) {
    counters.set(stmt, null); // what a bound that reads the counter itself sees
    counters.set(stmt, (counter = proveCounter(stmt, ranges)));
  }
  return counter;
}

function proveCounter(stmt: ts.ForStatement, ranges: StaticIntegerRangeContext): I32LoopVar | null {
  const start = counterStart(stmt.initializer);
  if (!start || !stmt.incrementor) return null;
  const step = counterStep(stmt.incrementor, start.name);
  if (!step) return null;
  const stores = storesInLoop(stmt, start.name);
  const last = lastValueInBody(stmt.condition, start.name, step, ranges);
  if (!stores || last === undefined) return null;

  // Seen from the direction the counter moves in: `ahead` is as far as it gets before the last step, `behind` as far
  // back. A whole iteration never moves it back, so none starts behind the loop's start and the stored constants.
  const along = Math.sign(step);
  const [forwards, backwards] = step > 0 ? [stores.up, stores.down] : [stores.down, stores.up];
  if (backwards > Math.abs(step)) return null;
  // A start the bound shuts out is let in only where the bound is wrong: by a sparse array's length.
  if (start.initValue * along > last * along) return null;
  const constants = stores.constants.map((value) => value * along);
  const ahead = Math.max(last * along, ...constants) + forwards;
  const behind = Math.min(start.initValue * along, ...constants) - backwards;
  const ends = [behind * along, (ahead + Math.abs(step)) * along];
  const [min, max] = [Math.min(...ends), Math.max(...ends)];
  return fitsInt32(min) && fitsInt32(max) ? { ...start, step, min, max } : null;
}

interface CounterStart {
  readonly name: string;
  readonly initValue: number;
}

/** `let i = <int32 literal>`, the head's only declaration. */
function counterStart(head: ts.ForInitializer | undefined): CounterStart | undefined {
  if (!head || !ts.isVariableDeclarationList(head) || head.declarations.length !== 1) return undefined;
  const { name, initializer } = head.declarations[0]!;
  if (!ts.isIdentifier(name) || !initializer || !ts.isNumericLiteral(initializer)) return undefined;
  const initValue = integerLiteral(initializer);
  return initValue !== undefined && fitsInt32(initValue) ? { name: name.text, initValue } : undefined;
}

function isNamed(expression: ts.Expression, name: string): boolean {
  return ts.isIdentifier(expression) && expression.text === name;
}

function integerLiteral(expression: ts.Expression): number | undefined {
  if (!ts.isNumericLiteral(expression)) return undefined;
  const value = Number(expression.text.replace(/_/g, ""));
  return Number.isSafeInteger(value) ? value : undefined;
}

/**
 * What `node` adds to the variable `name`: `i++`, `--i`, `i += 2`, `i -= 2`, `i = i + 2` or `i = i - 2` (#3907). Any
 * other node, and a step that is no integer literal, has no answer.
 */
function counterStep(node: ts.Node, name: string): number | undefined {
  const isCounter = (operand: ts.Expression): boolean => isNamed(operand, name);
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
    if (!isCounter(node.operand)) return undefined;
    if (node.operator === ts.SyntaxKind.PlusPlusToken) return 1;
    return node.operator === ts.SyntaxKind.MinusMinusToken ? -1 : undefined;
  }
  if (!ts.isBinaryExpression(node) || !isCounter(node.left)) return undefined;
  let { operatorToken, right } = node;
  if (operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    if (!ts.isBinaryExpression(right) || !isCounter(right.left)) return undefined;
    ({ operatorToken, right } = right);
  }
  const step = integerLiteral(right);
  if (step === undefined) return undefined;
  if (operatorToken.kind === ts.SyntaxKind.PlusToken || operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) {
    return step;
  }
  const subtracts =
    operatorToken.kind === ts.SyntaxKind.MinusToken || operatorToken.kind === ts.SyntaxKind.MinusEqualsToken;
  return subtracts ? -step : undefined;
}

const RELATIONS: Partial<Record<ts.SyntaxKind, NumberRelation>> = {
  [ts.SyntaxKind.LessThanToken]: "lt",
  [ts.SyntaxKind.LessThanEqualsToken]: "le",
  [ts.SyntaxKind.GreaterThanToken]: "gt",
  [ts.SyntaxKind.GreaterThanEqualsToken]: "ge",
};

/** The furthest value `condition` lets into the body, whatever its bound turns out to be. */
function lastValueInBody(
  condition: ts.Expression | undefined,
  name: string,
  step: number,
  ranges: StaticIntegerRangeContext,
): number | undefined {
  if (!condition || !ts.isBinaryExpression(condition)) return undefined;
  const { left, right, operatorToken } = condition;
  const relation = RELATIONS[operatorToken.kind];
  if (!relation) return undefined;
  const counterOnLeft = isNamed(left, name);
  if (!counterOnLeft && !isNamed(right, name)) return undefined;
  const bound = staticIntegerRange(ranges, counterOnLeft ? right : left);
  if (!bound) return undefined;
  const limit = step > 0 ? bound.max : bound.min;
  return lastCounterValue(counterOnLeft ? relation : mirroredRelation(relation), limit, step);
}

/** What the body does to the counter in one iteration: the most it adds and takes away, and the constants it stores. */
interface LoopStores {
  up: number;
  down: number;
  readonly constants: number[];
}

/**
 * The stores into the counter `name` inside `stmt` besides its start and step, or `undefined` for one that may leave
 * int32: another value, or a store that may run more than once in an iteration.
 */
function storesInLoop(stmt: ts.ForStatement, name: string): LoopStores | undefined {
  if (hasDynamicScope(stmt)) return undefined;
  const stores: LoopStores = { up: 0, down: 0, constants: [] };
  const visit = (node: ts.Node, once: boolean): boolean => {
    for (const { target } of identifierWritesOf(node)) {
      if (target.text !== name || bindsBelow(target, stmt)) continue;
      if (!once) return false;
      const step = counterStep(node, name);
      const constant = constantStored(node);
      if (step !== undefined) stores[step > 0 ? "up" : "down"] += Math.abs(step);
      else if (constant !== undefined) stores.constants.push(constant);
      else return false;
    }
    const childOnce = once && !ts.isIterationStatement(node, false) && !isFunctionScopeBoundary(node);
    return forEachChild(node, (child) => (visit(child, childOnce) ? undefined : true)) !== true;
  };
  return (!stmt.condition || visit(stmt.condition, false)) && visit(stmt.statement, true) ? stores : undefined;
}

/** The int32 literal a plain assignment stores. */
function constantStored(node: ts.Node): number | undefined {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return undefined;
  const { right } = node;
  const isNegative = ts.isPrefixUnaryExpression(right) && right.operator === ts.SyntaxKind.MinusToken;
  const magnitude = integerLiteral(isNegative ? right.operand : right);
  if (magnitude === undefined || (isNegative && magnitude === 0)) return undefined;
  const value = isNegative ? -magnitude : magnitude;
  return fitsInt32(value) ? value : undefined;
}

/** The function, class static block or file whose `var`s `stmt` sees first. */
export function varScopeOf(stmt: ts.ForStatement): ts.Node {
  let scope: ts.Node = stmt.parent;
  while (!ts.isSourceFile(scope) && !opensVarScope(scope)) scope = scope.parent;
  return scope;
}

const varScopeAnswers = new WeakMap<ts.Node, Map<string, boolean>>();

/**
 * Whether all of `scope` leaves an int32 in its `var` counter `name`. All declarations of a `var` share one local
 * (#3419), so each must head a loop with its own proof, and no store outside those loops may be anything but an int32
 * constant. A function declaration of that name stores a function (#8639): on entry to `scope`, or where sloppy code
 * reaches it in a block (B.3.2). In strict code it stays in its block; the counter loses its proof there too.
 */
function varScopeKeepsInt32(scope: ts.Node, name: string): boolean {
  const answers = varScopeAnswers.get(scope) ?? new Map<string, boolean>();
  varScopeAnswers.set(scope, answers);
  let answer = answers.get(name);
  if (answer === undefined) answers.set(name, (answer = storesInVarScope(scope, name)));
  return answer;
}

function storesInVarScope(scope: ts.Node, name: string): boolean {
  const isHere = (identifier: ts.Identifier): boolean => identifier.text === name && !bindsBelow(identifier, scope);
  const visit = (node: ts.Node, nested: boolean): boolean => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && isHere(node.name)) {
      const loop = node.parent.parent;
      // `counterInLoop` has seen every store in the loop.
      return (
        ts.isForStatement(loop) && loop.initializer === node.parent && counterInLoop(loop, NOTHING_CHECKED) !== null
      );
    }
    if (!nested && node !== scope && ts.isFunctionDeclaration(node) && node.name?.text === name) return false;
    for (const { target } of identifierWritesOf(node)) {
      if (isHere(target) && (nested || constantStored(node) === undefined) && !isInCounterLoop(node, name))
        return false;
    }
    const inner = nested || (node !== scope && isFunctionScopeBoundary(node));
    return forEachChild(node, (child) => (visit(child, inner) ? undefined : true)) !== true;
  };
  return !hasDynamicScope(scope) && visit(scope, false);
}

const confinedNames = new WeakMap<ts.Node, Map<string, boolean>>();

/**
 * Whether the counter of `stmt` is a function's `var` that only loops starting it name, none of them inside another, and
 * that those loops leave an integer: then no value of it leaves a loop, and each loop may keep it in a number local of
 * its own, as for `let`. A generator or async function keeps the one local its frame saves.
 */
export function isConfinedVarCounter(stmt: ts.ForStatement): boolean {
  const name = isVarHead(stmt) ? counterStart(stmt.initializer)?.name : undefined;
  const scope = varScopeOf(stmt);
  if (name === undefined || !isFunctionScopeBoundary(scope) || suspends(scope as ts.FunctionLikeDeclaration))
    return false;
  const answers = confinedNames.get(scope) ?? new Map<string, boolean>();
  confinedNames.set(scope, answers);
  let answer = answers.get(name);
  if (answer === undefined) answers.set(name, (answer = isNamedInItsLoopsOnly(scope, name)));
  return answer;
}

function isVarHead({ initializer }: ts.ForStatement): boolean {
  return !!initializer && ts.isVariableDeclarationList(initializer) && isVarDeclarationList(initializer);
}

export function suspends({ asteriskToken, modifiers }: ts.FunctionLikeDeclaration): boolean {
  return !!asteriskToken || !!modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword);
}

function isNamedInItsLoopsOnly(scope: ts.Node, name: string): boolean {
  const startsCounter = (node: ts.Node): node is ts.ForStatement & { initializer: ts.VariableDeclarationList } =>
    ts.isForStatement(node) && isVarHead(node) && counterStart(node.initializer)?.name === name;
  const isRedeclared = ({ parent }: ts.Identifier): boolean =>
    ts.isVariableDeclaration(parent) &&
    ts.isVariableDeclarationList(parent.parent) &&
    isVarDeclarationList(parent.parent) &&
    !startsCounter(parent.parent.parent);
  const visit = (node: ts.Node, loops: number): boolean => {
    if (ts.isIdentifier(node) && node.text === name) {
      const isMember = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
      return isMember || (loops === 1 && !isRedeclared(node)) || (loops === 0 && bindsBelow(node, scope));
    }
    if (node !== scope && isFunctionScopeBoundary(node)) loops = 2; // a closure may outlive the loop
    const starts = startsCounter(node);
    if (starts) {
      if (bindsBelow(node.initializer.declarations[0]!.name as ts.Identifier, scope)) return false; // `catch (i)`
      if (!holdsInteger(node)) return false;
    }
    return forEachChild(node, (child) => (visit(child, starts ? loops + 1 : loops) ? undefined : true)) !== true;
  };
  return !hasDynamicScope(scope) && visit(scope, 0);
}

/** Whether a loop around `store` starts the `var` counter `name` itself. */
function isInCounterLoop(store: ts.Node, name: string): boolean {
  for (let node = store.parent; node && !isFunctionScopeBoundary(node); node = node.parent) {
    if (ts.isForStatement(node) && counterStart(node.initializer)?.name === name) return true;
  }
  return false;
}
