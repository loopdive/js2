// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The value of an operand as a run has it. A call around an expression hands its value over, but the target of
// a store is a place and no value: what `x += 1` and `x++` read from it before they store is read beside it.
import { isAccess } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { isStoreOnlyTarget, isStoreTarget, outermostParenthesized } from "../../../src/shared/binding-writes.ts";
import { ts } from "../../../src/ts-api.ts";
import { type Held, type Realm, type Seen, UNSEEN } from "./probes.mts";
import { atRead } from "./run-members.mts";

export function atOperand(realm: Realm, operand: ts.Expression, see: (value: unknown) => Seen): Held {
  if (realm.sees(operand)) return [{ at: operand, see }];
  // `x = 1` reads nothing of `x`, and a pattern takes its target apart.
  if (!isStoreTarget(operand) || isStoreOnlyTarget(operand)) return UNSEEN;
  if (isAccess(operand)) return atRead(realm, operand, see, operand);
  const whole = outermostParenthesized(operand).parent;
  // The name is read a second time, which runs nothing but an accessor of the global object.
  const canRead = ts.isIdentifier(operand) && ts.isExpression(whole) && realm.sees(whole);
  return canRead ? [{ at: whole, read: { name: operand.text, when: "before" }, about: operand, see }] : UNSEEN;
}
