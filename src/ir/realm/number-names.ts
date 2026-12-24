// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9092) The keys that are Numbers whatever the program does, by the names it binds (`NameBinding`): `i` where every
 * `i` of the program starts as a Number and only takes Numbers. Such a key of a typed array names an element or
 * nothing. A BigInt past the safe integers names a property.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { resolvesToNonGlobalBinding } from "../analysis/ast-scope.js";
import { everyYieldedValue } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { answersNumber } from "../analysis/number-operations.js";
import type { NameBinding } from "./realm-member-writes.js";

/** Whether a key is a Number. */
export function numberKeys(bindings: ReadonlyMap<string, readonly NameBinding[]>): (key: ts.Expression) => boolean {
  const isNumber = (value: ts.Expression): boolean =>
    everyYieldedValue(value, (yielded) => {
      const node = skipOuterExpressions(yielded);
      // Code may write a global under a name the source does not spell, and the realm binds some (`undefined`).
      if (ts.isIdentifier(node)) return resolvesToNonGlobalBinding(node) && !holdsOther(node.text);
      return answersNumber(node, { isNumber, isNumberOrMissing: isNumber });
    });
  const holdsOther = leastFixpointOfQuestions()(
    (name: string): boolean => bindings.get(name)?.every(bindsNumber) !== true,
  );
  const bindsNumber = (binding: NameBinding): boolean => {
    if (binding.kind === "values") return binding.values.every(isNumber);
    if (binding.kind === "initializer" && isReadBeforeStored(binding.value)) return false;
    return "value" in binding && isNumber(binding.value);
  };
  return isNumber;
}

/** A `var` holds `undefined` until its initializer runs. */
const isReadBeforeStored = ({ parent }: ts.Expression): boolean =>
  (ts.getCombinedNodeFlags(parent) & ts.NodeFlags.BlockScoped) === 0;
