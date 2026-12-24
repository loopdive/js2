// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9092) The keys that are numbers whatever the program does, by the names it binds (`NameBinding`): `i` where every
 * `i` of the program starts as a number and only takes numbers. Such a key names no property but an element, so a store
 * under it is none of the key `undefined`.
 */
import { isNumericCompoundAssignment, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { someYieldedValue, yieldsOperandOrSum } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { isBitwiseOperator, isNumericArithmeticOperator } from "../analysis/operand-admissibility.js";
import type { NameBinding } from "./realm-member-writes.js";

/** Whether a key is a number (or a BigInt). `rebound` are the names a write may give another value by their text. */
export function numberKeys(
  bindings: ReadonlyMap<string, readonly NameBinding[]>,
  rebound: ReadonlySet<string>,
): (key: ts.Expression) => boolean {
  const mayBeOther = (value: ts.Expression): boolean =>
    someYieldedValue(skipOuterExpressions(value), (yielded) => {
      const node = skipOuterExpressions(yielded);
      if (ts.isIdentifier(node)) return holdsOther(node.text);
      if (ts.isPrefixUnaryExpression(node)) return node.operator === ts.SyntaxKind.ExclamationToken;
      if (yieldsOperandOrSum(node)) return mayBeOther(node.left) || mayBeOther(node.right);
      return !ts.isNumericLiteral(node) && !ts.isPostfixUnaryExpression(node) && !isArithmetic(node);
    });
  const holdsOther = leastFixpointOfQuestions()(
    (name: string): boolean => rebound.has(name) || bindings.get(name)?.some(bindsOther) !== false,
  );
  const bindsOther = (binding: NameBinding): boolean => {
    if (binding.kind === "values") return binding.values.some(mayBeOther);
    if (binding.kind === "initializer" && isReadBeforeStored(binding.value)) return true;
    return !("value" in binding) || mayBeOther(binding.value);
  };
  return (key) => !mayBeOther(key);
}

const isArithmetic = (node: ts.Expression): boolean =>
  ts.isBinaryExpression(node) &&
  [isNumericArithmeticOperator, isBitwiseOperator, isNumericCompoundAssignment].some((takes) =>
    takes(node.operatorToken.kind),
  );

/** A `var` holds `undefined` until its initializer runs. */
const isReadBeforeStored = ({ parent }: ts.Expression): boolean =>
  (ts.getCombinedNodeFlags(parent) & ts.NodeFlags.BlockScoped) === 0;
