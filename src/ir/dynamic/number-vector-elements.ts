// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) Which indexes of a proven number vector (`source-number-vectors.ts`) name an element, and which surely find
 * one. The caller proves that only methods of the table (`vector-methods.ts`) and element stores change the array and
 * that no function captures it.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import type { EmptyArrayInferenceResult } from "../arrays/array-element-inference.js";
import { type LocalArray, leastLengthBefore } from "../arrays/array-length-proof.js";
import { storedArguments, vectorMethodCall } from "../arrays/vector-methods.js";
import { countedLoopProvesElementRead } from "../control-flow/fixed-literal-loop-proof.js";

/** The literals and names that may hold one array, as the inference groups them: by the text of a name. */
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
  /** Every element is a number itself, not the `undefined` of a missing one. */
  readonly isGapless: (group: VectorGroup) => boolean;
  /** An array of the group may become shorter. */
  readonly shrinks: (group: VectorGroup) => boolean;
  /** The read finds an element, and what was stored there is a number itself, not the `undefined` of a missing one. */
  readonly findsElement: (element: ts.ElementAccessExpression) => boolean;
}

/**
 * The largest index a store may have. A store past the end fills the gap before it, which the realm's hash table would
 * not: at most 8 MB, about 2 ms.
 */
const MAX_STORED_INDEX = 2 ** 20;

export function vectorElements({ oracle, groupOf, bodyOf }: VectorGroups): VectorElements {
  /** Whether a node in the function of the group is one `finds` looks for. */
  const inBodyOf = (finds: (node: ts.Node, group: VectorGroup) => boolean): ((group: VectorGroup) => boolean) => {
    const answers = new Map<VectorGroup, boolean>();
    return (group) => {
      const visit = (node: ts.Node): boolean => finds(node, group) || forEachChild(node, visit) === true;
      if (!answers.has(group)) answers.set(group, visit(bodyOf(group)));
      return answers.get(group)!;
    };
  };
  const shrinks = inBodyOf((node, group) => {
    const call = vectorMethodCall(node);
    return call?.shrinks === true && groupOf(call.receiver) === group;
  });

  /** An upper bound of an index that is an integer and not negative. */
  const greatestIndex = (element: ts.ElementAccessExpression): number => {
    const range = staticIntegerRange({ oracle }, element.argumentExpression);
    return range !== undefined && range.min >= 0 ? range.max : Infinity;
  };
  /**
   * The declaration that allocates the vector: each name of one is initialized by the literal or by a name declared
   * before it. A name that only shares the text of one (a `catch` binding, a `for-of` head) has none.
   */
  const allocationOf = (vector: ts.Expression): ts.VariableDeclaration | undefined => {
    let name = skipOuterExpressions(vector);
    let end = Infinity;
    for (;;) {
      const declaration = oracle.variableDeclarationOf(name);
      if (declaration?.initializer === undefined || declaration.pos >= end) return undefined;
      const value = skipOuterExpressions(declaration.initializer);
      if (!ts.isIdentifier(value)) return declaration;
      name = value;
      end = declaration.pos;
    }
  };
  const arrayOf = (vector: ts.Expression): LocalArray | undefined => {
    const group = groupOf(vector);
    const allocation = allocationOf(vector);
    if (allocation === undefined) return undefined;
    // Two blocks may each declare the name for an array of their own: the inference groups by the name's text.
    const isReceiver = (expression: ts.Expression): boolean =>
      groupOf(expression) === group && allocationOf(expression) === allocation;
    return { allocation, isReceiver };
  };
  const isBelowLength = (element: ts.ElementAccessExpression, distance: number): boolean => {
    if (countedLoopProvesElementRead(element)) return true;
    const array = shrinks(groupOf(element.expression)!) ? undefined : arrayOf(element.expression);
    return array !== undefined && greatestIndex(element) + distance <= leastLengthBefore({ oracle }, array, element);
  };

  const hasElement = (element: ts.ElementAccessExpression): boolean => isBelowLength(element, 1);

  /** A store goes past the end, or copies what may be a missing element of an array. */
  const opensGap = inBodyOf((node, group) => {
    if (ts.isElementAccessExpression(node))
      return (
        groupOf(node.expression) === group &&
        isStoreTarget(node) &&
        !(isBelowLength(node, 0) && !isElementRead(storedInto(node)))
      );
    const call = vectorMethodCall(node);
    return call !== undefined && groupOf(call.receiver) === group && storedArguments(call).some(isElementRead);
  });
  const isGapless = (group: VectorGroup): boolean => !opensGap(group);

  return {
    isGapless,
    shrinks,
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
