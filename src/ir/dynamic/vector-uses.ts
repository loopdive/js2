// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The walk over what the program does with number vectors, for the modules that prove something about them. */
import { isStoreTarget, storedValue } from "../../shared/binding-writes.js";
import { isSizedArray, type SizedArray } from "../../shared/sized-arrays.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { EmptyArrayInferenceResult } from "../arrays/array-element-inference.js";
import { type VectorMethodCall, vectorMethodCall } from "../arrays/vector-methods.js";

/** The literals and names that may hold one array, as the inference groups them: by the text of a name. */
export type VectorGroup = EmptyArrayInferenceResult;

/** (#8537) Whether code in `root` stores into vectors of the groups `isOf` accepts, allocates one or calls a method on one, as asked. */
export function someVectorUse(
  groupOf: (expression: ts.Expression) => VectorGroup | undefined,
  isOf: (group: VectorGroup) => boolean,
  root: ts.Node,
  asked: {
    readonly store?: (element: ts.ElementAccessExpression) => boolean;
    readonly literal?: (literal: ts.ArrayLiteralExpression) => boolean;
    readonly sized?: (array: SizedArray) => boolean;
    /** Also for a call that makes a vector of such a group out of another one. */
    readonly call: (call: VectorMethodCall) => boolean;
  },
): boolean {
  const isUsed = (vector: ts.Expression): boolean => {
    const group = groupOf(vector);
    return group !== undefined && isOf(group);
  };
  const isAsked = (node: ts.Node): boolean => {
    if (ts.isElementAccessExpression(node)) {
      if (asked.store && isUsed(node.expression) && isStoreTarget(node) && asked.store(node)) return true;
    } else if (ts.isArrayLiteralExpression(node)) {
      if (asked.literal && isUsed(node) && asked.literal(node)) return true;
    } else if (isSizedArray(node)) {
      if (asked.sized && isUsed(node) && asked.sized(node)) return true;
    } else {
      const called = vectorMethodCall(node);
      const ofGroup = called && [called.receiver, called.call].some(isUsed);
      if (ofGroup && asked.call(called)) return true;
    }
    return forEachChild(node, isAsked) === true;
  };
  return isAsked(root);
}

/** What code of the program puts into a vector. */
export interface StoredValue {
  /** Absent where a pattern or the head of a loop stores. */
  readonly value?: ts.Expression;
  /** The vector that a store or a method puts the value into. A literal has its elements from the start. */
  readonly vector?: ts.Expression;
}

/** The values that the literals, stores and methods in `root` put into the vectors of `group`. */
export function storedValues(
  groupOf: (expression: ts.Expression) => VectorGroup | undefined,
  group: VectorGroup,
  root: ts.Node,
): readonly StoredValue[] {
  const stored: StoredValue[] = [];
  someVectorUse(groupOf, (used) => used === group, root, {
    store: (element) => {
      stored.push({ value: storedValue(element), vector: element.expression });
      return false;
    },
    literal: ({ elements }) => {
      stored.push(...elements.map((value) => ({ value })));
      return false;
    },
    call: ({ call, receiver, method }) => {
      // The call may be of the group only for the vector it answers.
      if (groupOf(receiver) !== group) return false;
      const values = call.arguments.filter((_, index) => method.arguments[index] === "stored");
      stored.push(...values.map((value) => ({ value, vector: receiver })));
      return false;
    },
  });
  return stored;
}
