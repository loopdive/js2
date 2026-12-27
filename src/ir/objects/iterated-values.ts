// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the source iterates: the sites that run GetIterator, the values they spell and the statics that run it. */
import { ts } from "../../ts-api.js";
import { MAP_GROUP_BY } from "../../shared/contracts/keyed-collections.js";
import { ITERATING_COMBINATORS } from "../../shared/contracts/promise-members.js";
import { destructuring } from "../bindings/destructuring-pattern-shape.js";
import { iteratorKeyReceiver } from "../dynamic/dynamic-member-keys.js";
import {
  isTypedArrayFamily,
  realmConstructorId,
  type RealmConstructor,
  type RealmFamily,
} from "../program/builtin-prototype-keys.js";
import { newTargetCallee } from "./new-target-survey.js";
import type { ProgramLane } from "./source-plain-objects.js";

/** The realm constructor `callee` names, if it names one. */
export const namedConstructor = (callee: ts.Expression): RealmConstructor | undefined =>
  ts.isIdentifier(callee) ? realmConstructorId(callee.text) : undefined;

/** Whether `ctor` runs GetIterator on an argument. */
export const iteratesArgument = (ctor: RealmConstructor | undefined): boolean =>
  ctor?.family === "collection" || isTypedArrayFamily(ctor?.family) || ctor?.name === "AggregateError";

/** The constructor whose object `node` may make from an argument: a `new`'s, or a {@link newTargetCallee}. */
const argumentConstructor = (node: ts.Node): ts.Expression | undefined =>
  ts.isNewExpression(node) ? (node.arguments?.length ? node.expression : undefined) : newTargetCallee(node);

/**
 * (#8126) `node` may run GetIterator on a value it does not spell: a for-of, a spread, an array pattern, a `yield*`, or
 * a collection or TypedArray constructed from an argument.
 */
export const iteratesValue = (node: ts.Node): boolean => {
  const ctor = argumentConstructor(node);
  if (ctor !== undefined) return iteratesArgument(namedConstructor(ctor));
  return (
    ts.isForOfStatement(node) ||
    ts.isSpreadElement(node) ||
    ts.isArrayBindingPattern(node) ||
    (ts.isYieldExpression(node) && node.asteriskToken !== undefined) ||
    (ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isArrayLiteralExpression(node.left))
  );
};

/** The statics that run GetIterator on their first argument, by the family of their constructor. */
const ITERATING_STATICS: Partial<Record<RealmFamily, readonly string[]>> = {
  array: ["from", "fromAsync"],
  typedArray: ["from"],
  bigintArray: ["from"],
  object: ["fromEntries", "groupBy"],
  collection: [MAP_GROUP_BY],
  promise: ITERATING_COMBINATORS,
};

/**
 * (#8129) The value the source at `node` runs GetIterator on, where it spells one: a for-of's, a spread's or a
 * `yield*`'s operand, an array pattern's initializer or assigned value, the first argument of a keyed collection's
 * constructor or of one of {@link ITERATING_STATICS}, or the receiver of a `[Symbol.iterator]` read.
 */
function iteratedOperand(node: ts.Node): ts.Expression | undefined {
  if (ts.isForOfStatement(node) || ts.isSpreadElement(node)) return node.expression;
  if (ts.isNewExpression(node))
    return namedConstructor(node.expression)?.family === "collection" ? node.arguments?.[0] : undefined;
  if (ts.isYieldExpression(node)) return node.asteriskToken && node.expression;
  const { target, value } = destructuring(node) ?? {};
  if (target) return ts.isArrayBindingPattern(target) || ts.isArrayLiteralExpression(target) ? value : undefined;
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee)) return undefined;
    const family = namedConstructor(callee.expression)?.family;
    return family && ITERATING_STATICS[family]?.includes(callee.name.text) ? node.arguments[0] : undefined;
  }
  return ts.isElementAccessExpression(node) && iteratorKeyReceiver(node.argumentExpression) !== undefined
    ? node.expression
    : undefined;
}

/** Whether the head of the loop `node` assigns to an array pattern that takes apart a string: a for-in's key, or an element. */
function headIteratesString(
  node: ts.ForInStatement | ts.ForOfStatement,
  iteratesAsString: ProgramLane["iteratesAsString"],
): boolean {
  if (!ts.isArrayLiteralExpression(node.initializer)) return false;
  if (ts.isForInStatement(node)) return true;
  const { expression } = node;
  return ts.isArrayLiteralExpression(expression) && expression.elements.some((element) => iteratesAsString?.(element));
}

/** (#8129) Whether the source at `node` iterates a value that may be a string (`ProgramLane`'s `iteratesAsString`). */
export function iteratesStringAt(node: ts.Node, iteratesAsString: ProgramLane["iteratesAsString"]): boolean {
  if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && headIteratesString(node, iteratesAsString))
    return true;
  // A binding pattern has the type of the value it takes apart, which a parameter, a catch or a loop does not spell.
  const iterated = ts.isArrayBindingPattern(node) ? node : iteratedOperand(node);
  return iterated !== undefined && iteratesAsString?.(iterated) === true;
}

/** Whether the source names one of {@link ITERATING_STATICS}. */
export const namesIteratingStatic = (memberNames: ReadonlySet<string>): boolean =>
  Object.values(ITERATING_STATICS).some((names) => names.some((name) => memberNames.has(name)));
