// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10771) Functions that run once at most, since a parameter of a helper lets no second call through. This is how a
 * bundler runs a module where the program first asks for it:
 *
 *     var commonJS = (run, module) => () => module || run((module = { exports: {} }).exports, module), module.exports;
 *     var load = commonJS((exports) => { … });
 */
import type ts from "typescript";
import { outermostParenthesized, skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { suspends } from "../loop-counter.js";
import { isInside } from "../loop-shape.js";
import type { Evaluation } from "./evaluation.js";
import { type Known, objectsOf } from "./known.js";
import { nameInList } from "./listed-names.js";
import { isFunction } from "./source-index.js";
import { codeAround, isAssignment } from "./start-up.js";

/** What keeps a call from running again. */
interface Latch {
  readonly parameter: ts.ParameterDeclaration;
  /** The stores that let it run again, each in a `throw`: `catch (error) { throw module = 0, error; }`. */
  readonly openings: readonly ts.Identifier[];
}

/** After such a store the operator does not get to its right side. */
const SHUTS: ReadonlyMap<ts.SyntaxKind, (stored: ts.Expression) => boolean> = new Map([
  [api.SyntaxKind.BarBarToken, isLiteralObject],
  [api.SyntaxKind.AmpersandAmpersandToken, (stored) => api.isNumericLiteral(stored) && stored.text === "0"],
]);

/** Runs no other code. */
function isLiteralObject(node: ts.Expression): boolean {
  return (
    api.isObjectLiteralExpression(node) &&
    node.properties.every((each) => api.isPropertyAssignment(each) && isLiteralObject(each.initializer))
  );
}

/** Whether the call evaluates `store` right after what it calls. */
function isFirstArgument(store: ts.Expression, call: ts.CallExpression): boolean {
  let at = store;
  while (api.isParenthesizedExpression(at.parent) || api.isPropertyAccessExpression(at.parent)) at = at.parent;
  return call.arguments[0] === at;
}

/** `catch (error) { throw error; }`, also `throw module = 0, error;`: no code of the program runs for it. */
function isPassedOn({ variableDeclaration, block }: ts.CatchClause): boolean {
  const [first] = block.statements;
  if (!first || !api.isThrowStatement(first) || !variableDeclaration) return false;
  let thrown = skipOuterExpressions(first.expression);
  while (isBehindStore(thrown)) thrown = skipOuterExpressions(thrown.right);
  const { name } = variableDeclaration;
  return api.isIdentifier(thrown) && api.isIdentifier(name) && thrown.text === name.text;
}

/** `name = 0, value` */
const isBehindStore = (node: ts.Expression): node is ts.BinaryExpression =>
  api.isBinaryExpression(node) &&
  node.operatorToken.kind === api.SyntaxKind.CommaToken &&
  isAssignment(node.left) &&
  api.isIdentifier(node.left.left) &&
  api.isNumericLiteral(node.left.right);

/** Whether an exception in `part` of the statement leaves it, and the statement runs no code for that. */
const passesOn = ({ tryBlock, catchClause, finallyBlock }: ts.TryStatement, part: ts.Node): boolean =>
  finallyBlock ? part === finallyBlock : part !== tryBlock || isPassedOn(catchClause!);

export class SingleRuns {
  constructor(private readonly evaluation: Evaluation) {}

  /** Those that the question is about at the moment. Functions that only call each other never run. */
  readonly #asked = new Set<ts.Node>();

  /** Whether `fn` runs once at most. More code can still turn out to call it, so the answer is found when it is asked for. */
  has(fn: ts.Node): boolean {
    const [call, ...others] = this.evaluation.flow.functions.callersOf(fn);
    if (!call || others.length > 0 || !api.isCallExpression(call) || this.#asked.has(fn)) return false;
    const latch = this.#latchOf(call);
    if (!latch) return false;
    this.#asked.add(fn);
    const hasOne = this.#hasOneLatch(fn, call, latch);
    this.#asked.delete(fn);
    return hasOne && latch.openings.every((each) => this.#endsFile(each, new Set()));
  }

  /** Whether `call` finds `fn` in one run of the helper alone, which runs once. */
  #hasOneLatch(fn: ts.Node, { expression }: ts.CallExpression, { parameter }: Latch): boolean {
    const { flow, valueHere } = this.evaluation;
    const { contexts, functions } = flow;
    const isOnlyOne = (): boolean => this.#runsNothing(expression) && flow.isOnlyOne(parameter);
    const runs = contexts.each(expression, () =>
      contexts.current && isAmong(fn, valueHere(expression)) ? [isOnlyOne()] : [],
    );
    const isApart = contexts.within(undefined, () => !functions.isReached(parameter.parent));
    return isApart && runs.flat().length === 1 && runs.flat()[0]!;
  }

  /**
   * The parameter before `||` or `&&` that the call itself changes, so that the next one does not get there. No code runs
   * between the test and that store: the call is the first that is evaluated behind the operator.
   */
  #latchOf(call: ts.CallExpression): Latch | undefined {
    let at: ts.Expression = outermostParenthesized(call);
    while (isStoreInName(at.parent, at)) at = outermostParenthesized(at.parent);
    const { parent } = at;
    if (!api.isBinaryExpression(parent) || parent.right !== at) return undefined;
    const shuts = SHUTS.get(parent.operatorToken.kind);
    return shuts && this.#latchOn(parent.left, shuts, call);
  }

  #latchOn(
    tested: ts.Expression,
    shuts: (stored: ts.Expression) => boolean,
    call: ts.CallExpression,
  ): Latch | undefined {
    const name = skipOuterExpressions(tested);
    const symbol = api.isIdentifier(name) ? this.evaluation.symbolOf(name) : undefined;
    const stores = symbol && this.evaluation.names.storesInParameter(symbol);
    const closing = stores?.find((store) => isInside(store, call));
    const store = closing && outermostParenthesized(closing).parent;
    if (!store || !isAssignment(store) || !shuts(store.right) || !isFirstArgument(store, call)) return undefined;
    const openings = stores!.filter((each) => each !== closing);
    return openings.every(isThrown)
      ? { parameter: symbol!.valueDeclaration as ts.ParameterDeclaration, openings }
      : undefined;
  }

  /** Whether getting the function `callee` runs no code of the program, which could get to the call again. */
  #runsNothing(callee: ts.Expression): boolean {
    const { flow, valueHere } = this.evaluation;
    const node = skipOuterExpressions(callee);
    if (api.isBinaryExpression(node) && api.isNumericLiteral(node.left)) return this.#runsNothing(node.right);
    if (api.isIdentifier(node)) return true;
    if (!api.isElementAccessExpression(node) || !api.isIdentifier(node.expression)) return false;
    // `modules[names(modules)[0]]`
    const names = nameInList(node.argumentExpression, this.evaluation);
    const holder = valueHere(node.expression);
    return names !== undefined && [...names].every((name) => !flow.runsGetter(holder, String(name), node));
  }

  /** Whether an exception at `node` ends the file, so that no code of it runs again: none on the way catches it. */
  #endsFile(node: ts.Node, seen: Set<ts.Node>): boolean {
    const code = codeAround(node);
    for (let at = node; at !== code && at.parent; at = at.parent)
      if (api.isTryStatement(at.parent) && !passesOn(at.parent, at)) return false;
    if (!code || seen.has(code)) return true;
    if (!isFunction(code) || suspends(code)) return false;
    seen.add(code);
    const { functions, valueAt } = this.evaluation.flow;
    return [...functions.callersOf(code)].every(
      (call) =>
        api.isCallExpression(call) &&
        call.getSourceFile() === node.getSourceFile() &&
        isAmong(code, valueAt(call.expression)) &&
        this.#endsFile(call, seen),
    );
  }
}

const isAmong = (fn: ts.Node, called: Known): boolean => objectsOf(called).some(({ origin }) => origin.at === fn);

/** Whether the store stands in the `throw` that passes an exception on. */
const isThrown = (store: ts.Node): boolean => {
  const clause = api.findAncestor(store, api.isCatchClause);
  return (
    clause !== undefined &&
    isPassedOn(clause) &&
    isInside(store, clause.block.statements[0]!) &&
    codeAround(clause) === codeAround(store)
  );
};

/** `name = value` */
const isStoreInName = (node: ts.Node, value: ts.Expression): node is ts.BinaryExpression =>
  isAssignment(node) && node.right === value && api.isIdentifier(node.left);
