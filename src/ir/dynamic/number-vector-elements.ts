// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) Which indexes of a proven number vector (`source-number-vectors.ts`) name an element, and which surely find
 * one. The caller proves that only `push` and element stores change the array and that no function captures it.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import type { EmptyArrayInferenceResult } from "../arrays/array-element-inference.js";
import { type LocalArray, leastLengthBefore } from "../arrays/array-length-proof.js";
import { countedLoopProvesElementRead } from "../control-flow/fixed-literal-loop-proof.js";

/** The literals and names that may hold one array, as the inference groups them. */
export type VectorGroup = EmptyArrayInferenceResult;

export interface VectorGroups {
  readonly oracle: TypeOracle;
  readonly groupOf: (expression: ts.Expression) => VectorGroup | undefined;
  /** The body of the function every use of the group is in. */
  readonly bodyOf: (group: VectorGroup) => ts.Node;
}

export interface VectorElements {
  /** (#8382) The access reads or stores an element the vector surely has by then. */
  readonly hasElement: (element: ts.ElementAccessExpression) => boolean;
  /** The index names an element, not a property, and one close enough that filling the gap before it is cheap. */
  readonly namesElement: (element: ts.ElementAccessExpression) => boolean;
  /** The read finds an element, and what was stored there is a number itself, not the `undefined` of a missing one. */
  readonly findsElement: (element: ts.ElementAccessExpression) => boolean;
}

/**
 * The largest index a store may have. A store past the end fills the gap before it, which the realm's hash table would
 * not: at most 8 MB, about 2 ms.
 */
const MAX_STORED_INDEX = 2 ** 20;

export function vectorElements({ oracle, groupOf, bodyOf }: VectorGroups): VectorElements {
  const gapless = new Map<VectorGroup, boolean>();

  /** An upper bound of an index that is an integer and not negative. */
  const greatestIndex = (element: ts.ElementAccessExpression): number => {
    const range = staticIntegerRange({ oracle }, element.argumentExpression);
    return range !== undefined && range.min >= 0 ? range.max : Infinity;
  };
  /** Every name of the group is initialized once, by another one or by the literal. */
  const arrayOf = (vector: ts.Expression): LocalArray => {
    const allocation = oracle.variableDeclarationOf(skipOuterExpressions(vector))!;
    const value = skipOuterExpressions(allocation.initializer!);
    if (ts.isIdentifier(value)) return arrayOf(value);
    const group = groupOf(value);
    return { allocation, isReceiver: (expression) => groupOf(expression) === group };
  };
  const isBelowLength = (element: ts.ElementAccessExpression, distance: number): boolean =>
    countedLoopProvesElementRead(element) ||
    greatestIndex(element) + distance <= leastLengthBefore({ oracle }, arrayOf(element.expression), element);

  const hasElement = (element: ts.ElementAccessExpression): boolean => isBelowLength(element, 1);

  /** No store goes past the end, and none copies what may be a missing element of an array. */
  const isGapless = (group: VectorGroup): boolean => {
    const opensGap = (node: ts.Node): boolean =>
      (ts.isElementAccessExpression(node) &&
        groupOf(node.expression) === group &&
        isStoreTarget(node) &&
        !(isBelowLength(node, 0) && !isElementRead(storedInto(node)))) ||
      (ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        groupOf(node.expression.expression) === group &&
        isElementRead(node.arguments[0])) ||
      forEachChild(node, opensGap) === true;
    if (!gapless.has(group)) gapless.set(group, !opensGap(bodyOf(group)));
    return gapless.get(group)!;
  };

  return {
    hasElement,
    namesElement: (element) => countedLoopProvesElementRead(element) || greatestIndex(element) <= MAX_STORED_INDEX,
    findsElement: (element) => isGapless(groupOf(element.expression)!) && hasElement(element),
  };
}

/** What a plain assignment puts into `target`. An update or a compound assignment stores a number it computed. */
function storedInto(target: ts.Expression): ts.Expression | undefined {
  const user = target.parent;
  return ts.isBinaryExpression(user) && user.operatorToken.kind === ts.SyntaxKind.EqualsToken ? user.right : undefined;
}

function isElementRead(value: ts.Expression | undefined): boolean {
  return value !== undefined && ts.isElementAccessExpression(skipOuterExpressions(value));
}
