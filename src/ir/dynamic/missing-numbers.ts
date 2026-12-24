// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8993) What the NaN in a number out of memory of numbers may be: the `undefined` of a missing element, or NaN itself.
 * As a key the two differ. `X[NaN]` is no element and no property of a typed array, and `X[undefined]` is the property
 * "undefined", which a store creates and a read finds. So a key that may be missing has to be one that is NaN for no
 * other reason.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { type IdentifierWrite, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { someYieldedValue } from "../analysis/carrier-expression.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { isBitwiseOperator } from "../analysis/operand-admissibility.js";
import { reachingWrites } from "../analysis/reaching-writes.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import { vectorMethodCall } from "../arrays/vector-methods.js";
import type { InitializedLocal } from "./proven-numbers.js";

export interface MissingNumberProgram {
  readonly oracle: TypeOracle;
  readonly solved: FixpointQuestions;
  readonly isInitializedLocal: (declaration: ts.VariableDeclaration) => declaration is InitializedLocal;
  readonly otherWrites: (name: ts.Identifier) => readonly IdentifierWrite[] | undefined;
  readonly findsElement: (read: ts.ElementAccessExpression) => boolean;
  /** An element there is, or a property a store under a missing key made, may be NaN. */
  readonly holdsNaN: (array: ts.Expression) => boolean;
}

export interface MissingNumbers {
  /** The number may stand for a missing element. */
  readonly mayBeMissing: (value: ts.Expression) => boolean;
  /** The number may be NaN, and not for a missing element. */
  readonly mayBeNaN: (value: ts.Expression) => boolean;
}

export function missingNumbers(program: MissingNumberProgram): MissingNumbers {
  const { oracle, solved, isInitializedLocal, otherWrites, findsElement, holdsNaN } = program;
  const writesSeenBy = new Map<InitializedLocal, ReturnType<typeof reachingWrites>>();
  /** The writes of `local` that `read` may see. */
  const seenWrites = (local: InitializedLocal, writes: readonly IdentifierWrite[], read: ts.Identifier) => {
    let seenBy = writesSeenBy.get(local);
    if (!seenBy) {
      const targets = writes.map(({ target }) => target);
      seenBy = reachingWrites(local, targets);
      writesSeenBy.set(local, seenBy);
    }
    return seenBy(read);
  };
  /** Some value `name` may read out of its local answers `asked`; `ofUpdate` is the answer for `v++` and `v += x`. */
  const reads = (asked: (value: ts.Expression) => boolean, ofUpdate: boolean) =>
    solved((name: ts.Identifier): boolean => {
      const local = localOf(name)!;
      const writes = otherWrites(local.name);
      if (!writes) return true;
      const seen = seenWrites(local, writes, name);
      return (
        (seen.has(local.name) && asked(local.initializer)) ||
        writes.some((write) => seen.has(write.target) && (write.kind === "value" ? asked(write.expr) : ofUpdate))
      );
    });
  const localOf = (node: ts.Expression): InitializedLocal | undefined => {
    const variable = ts.isIdentifier(node) ? oracle.variableDeclarationOf(node) : undefined;
    return variable && isInitializedLocal(variable) ? variable : undefined;
  };
  const mayBeMissing = (value: ts.Expression): boolean =>
    someYieldedValue(skipOuterExpressions(value), (yielded) => {
      const node = skipOuterExpressions(yielded);
      if (ts.isElementAccessExpression(node)) return !findsElement(node);
      // Any other variable with a number in it takes no value that may be missing.
      return localOf(node) ? readsMissing(node as ts.Identifier) : vectorMethodCall(node)?.method.result === "element";
    });
  const readsMissing = reads(mayBeMissing, false);
  const mayBeNaN = (value: ts.Expression): boolean =>
    someYieldedValue(skipOuterExpressions(value), (yielded) => {
      const node = skipOuterExpressions(yielded);
      if (staticIntegerRange({ oracle }, node)) return false;
      if (ts.isElementAccessExpression(node)) return holdsNaN(node.expression);
      if (ts.isBinaryExpression(node)) return !isBitwiseOperator(node.operatorToken.kind);
      return !localOf(node) || readsNaN(node as ts.Identifier);
    });
  const readsNaN = reads(mayBeNaN, true);
  return { mayBeMissing, mayBeNaN };
}
