// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// What a Prepared program's source iterates, and the iterator families it holds for that (`programObjects`).
import { iteratorKeyReceiver } from "../dynamic/dynamic-member-keys.js";
import { ts } from "../../ts-api.js";
import {
  COLLECTION_DEFAULT_ITERATION,
  COLLECTION_ITERATOR_KINDS,
  ITERATION_KINDS,
  isTypedArrayFamily,
  realmConstructorId,
  type RealmConstructor,
  type RealmFamily,
} from "../program/builtin-prototype-keys.js";
import { classHeritage } from "../classes/derived-constructors.js";

/** The realm constructor `callee` names, if it names one. */
const namedConstructor = (callee: ts.Expression): RealmConstructor | undefined =>
  ts.isIdentifier(callee) ? realmConstructorId(callee.text) : undefined;

/** Whether `ctor` runs GetIterator on an argument. */
const iteratesArgument = (ctor: RealmConstructor | undefined): boolean =>
  ctor?.family === "collection" || isTypedArrayFamily(ctor?.family) || ctor?.name === "AggregateError";

/** (#8126) Whether `node` makes an object from an argument its constructor iterates: by `new`, or (#8441) `super`. */
function constructsByIteration(node: ts.Node): boolean {
  const byNew = ts.isNewExpression(node) && node.arguments?.length ? node.expression : undefined;
  const ctor = ts.isClassLike(node) ? classHeritage(node) : byNew;
  return ctor !== undefined && iteratesArgument(namedConstructor(ctor));
}

/**
 * (#8129) The value the source at `node` runs GetIterator on, where it spells one: a for-of's, a spread's or a
 * `yield*`'s operand, an array pattern's initializer or assigned value, the first argument of a keyed collection's
 * constructor or of an Array's or a TypedArray's `from`, or the receiver of a `[Symbol.iterator]` read.
 */
function iteratedOperand(node: ts.Node): ts.Expression | undefined {
  if (ts.isForOfStatement(node) || ts.isSpreadElement(node)) return node.expression;
  if (ts.isNewExpression(node))
    return namedConstructor(node.expression)?.family === "collection" ? node.arguments?.[0] : undefined;
  if (ts.isYieldExpression(node)) return node.asteriskToken && node.expression;
  if (ts.isVariableDeclaration(node)) return ts.isArrayBindingPattern(node.name) ? node.initializer : undefined;
  if (ts.isBinaryExpression(node))
    return node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isArrayLiteralExpression(node.left)
      ? node.right
      : undefined;
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const family =
      ts.isPropertyAccessExpression(callee) && callee.name.text === "from"
        ? namedConstructor(callee.expression)?.family
        : undefined;
    return family === "array" || isTypedArrayFamily(family) ? node.arguments[0] : undefined;
  }
  return ts.isElementAccessExpression(node) && iteratorKeyReceiver(node.argumentExpression) !== undefined
    ? node.expression
    : undefined;
}

/** Whether `pattern` destructures a catch binding, which has no initializer to inspect: it may receive a string. */
function destructuresCaught(pattern: ts.ArrayBindingPattern): boolean {
  let owner: ts.Node = pattern.parent;
  while (ts.isBindingElement(owner) || ts.isObjectBindingPattern(owner) || ts.isArrayBindingPattern(owner))
    owner = owner.parent;
  return ts.isVariableDeclaration(owner) && ts.isCatchClause(owner.parent);
}

/** (#8316, #8337) A spread argument of a call or a `new`, which uses the iterator protocol and the caller's list reader on an array. */
export const isCallSpread = (node: ts.Node): boolean =>
  ts.isSpreadElement(node) && (ts.isCallExpression(node.parent) || ts.isNewExpression(node.parent));

/** `stringTyped`: `ProgramLane.stringTyped`. `namesCollection`: the program may read `Map` or `Set` without naming it. */
export function iterationSurvey(stringTyped: ((node: ts.Expression) => boolean) | undefined, namesCollection: boolean) {
  let iteratorKey = false;
  let namesIterationKind = false;
  let iterates = false;
  let iteratesString = false;
  return {
    /** `ctor`: the realm constructor `node` reads. */
    note(node: ts.Node, ctor: RealmConstructor | undefined) {
      namesCollection ||= COLLECTION_ITERATOR_KINDS.some((name) => name === ctor?.name);
      const operand = iteratedOperand(node);
      // A `[Symbol.iterator]` read iterates nothing itself: `iteratorKey` counts it.
      iterates ||=
        (operand !== undefined && !ts.isElementAccessExpression(node)) ||
        ts.isArrayBindingPattern(node) ||
        constructsByIteration(node);
      iteratesString ||= ts.isArrayBindingPattern(node)
        ? destructuresCaught(node)
        : operand !== undefined && stringTyped?.(operand) === true;
      iteratorKey ||=
        isCallSpread(node) ||
        (ts.isPropertyAccessExpression(node) &&
          node.name.text === "iterator" &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "Symbol");
    },
    /** A value of the program may be `ctor`, whose call or `new` through it may iterate. */
    noteValue(ctor: RealmConstructor) {
      iterates ||= iteratesArgument(ctor);
    },
    noteMember(member: string) {
      namesIterationKind ||= ITERATION_KINDS.some((kind) => kind === member);
    },
    /** Adds the iterator families to `families`, and the methods a program reads by @@iterator to `methodValues`. */
    reserve(families: Set<RealmFamily>, methodValues: Set<string>, memberNames: ReadonlySet<string>) {
      const makesIterator = namesIterationKind || iteratorKey;
      // (#8114) `keys`, `values` and `entries` of an array or a TypedArray create an array iterator; (#8119) so does its
      // @@iterator, which is their `values` read as a value.
      if (makesIterator && (families.has("array") || families.has("typedArray"))) {
        families.add("arrayIterator");
        if (iteratorKey) methodValues.add("values");
      }
      // (#8126) A Map or a Set iterator is created by `entries`, `keys` or `values`, by @@iterator (`entries` or `values`
      // read as a value), and by an iteration that may reach a Map or a Set (Array.from included).
      if (namesCollection && (iterates || makesIterator || memberNames.has("from"))) {
        families.add("collectionIterator");
        if (iteratorKey) Object.values(COLLECTION_DEFAULT_ITERATION).forEach((name) => methodValues.add(name));
      }
      if (iteratesString) families.add("stringIterator");
      return { iteratorKey, iteratesString };
    },
  };
}
