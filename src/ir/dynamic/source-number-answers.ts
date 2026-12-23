// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { OrdinaryObjectAccess } from "../../frontend/builtins/prepare-ordinary-object-access.js";
import { ts } from "../../ts-api.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { stringMemberReadLowerable } from "../capability.js";
import { realmConstantRead, realmMathPlan, type RealmGlobals } from "../realm/realm-static-call.js";

export interface NumberAnswerFacts {
  readonly checker: ts.TypeChecker;
  readonly globals: RealmGlobals;
  readonly solved: FixpointQuestions;
  /** The value may be the dynamic value. */
  readonly carries: (expression: ts.Expression) => boolean;
  readonly plannedRead: OrdinaryObjectAccess["preparedOrdinaryPropertyRead"];
}

/**
 * (#8668) Whether from-ast lowers a value to a number whatever it reads: a call of the unchanged `Math`, whose intrinsic
 * converts its arguments, (#7350 B3a) a constant a realm constructor holds (`Number.MAX_VALUE`), the length of a typed
 * string, and a member read planned to unbox a number.
 */
export function sourceNumberAnswers(facts: NumberAnswerFacts): (node: ts.Expression) => boolean {
  const { checker, globals, solved, carries, plannedRead } = facts;
  const isTypedString = (receiver: ts.Expression): boolean =>
    (checker.getTypeAtLocation(receiver).flags & ts.TypeFlags.StringLike) !== 0 && !carries(receiver);
  // Asked for "no number", because a "yes" of the fixpoint must stand for the dynamic value: a read met again while it is
  // being answered counts as a number.
  const readsNoNumber = solved((read: ts.PropertyAccessExpression): boolean => {
    const result = plannedRead(read)?.resultType;
    return result?.kind !== "val" || result.val.kind !== "f64";
  });
  return (node) => {
    if (ts.isCallExpression(node)) return realmMathPlan(node, globals.foldsBuiltinMember) !== undefined;
    if (!ts.isPropertyAccessExpression(node)) return false;
    if (realmConstantRead(node, globals.isPristineGlobal) !== undefined) return true;
    if (stringMemberReadLowerable(node.name.text) && isTypedString(node.expression)) return true;
    return !readsNoNumber(node);
  };
}
