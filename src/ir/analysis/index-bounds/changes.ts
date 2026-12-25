// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9238) What changes a variable or the length of an array, and what that makes of a claim. */
import type { ts } from "../../../ts-api.js";
import { isInside } from "../loop-shape.js";
import { type OrderClaim, type Quantity, ZERO } from "./claims.js";

export type Change = {
  /** The expression or declaration that changes the quantity once its operands have been evaluated. */
  readonly node: ts.Node;
} & (
  | { readonly kind: "value"; readonly value: ts.Expression }
  /** `v++` and `v--` */
  | { readonly kind: "step"; readonly by: number }
  /** The array is a new one, with at least and at most so many elements. */
  | { readonly kind: "allocates"; readonly least: number; readonly most: number }
  /** (#9377) The array is a new one with `size` elements, or the program throws. */
  | { readonly kind: "measures"; readonly size: ts.Expression }
  /** The length grows by at least and at most so many elements. */
  | { readonly kind: "resizes"; readonly least: number; readonly most: number }
  /** `a[index] = v` */
  | { readonly kind: "stores"; readonly index: ts.Expression }
  | { readonly kind: "unknown" }
);

/** What has to hold before `changed` grows by between `least` and `most` for `claim` to hold after it. */
export function beforeGrowth(
  claim: OrderClaim,
  changed: Quantity,
  { least, most }: { readonly least: number; readonly most: number },
): OrderClaim {
  let { slack } = claim;
  if (claim.least === changed) slack -= most;
  if (claim.greatest === changed) slack += least;
  return { ...claim, slack };
}

/** The same for a new array, which grows from nothing. */
export function beforeAllocation(
  claim: OrderClaim,
  length: Quantity,
  size: { readonly least: number; readonly most: number },
): OrderClaim {
  const { least, greatest, slack } = beforeGrowth(claim, length, size);
  return {
    kind: "order",
    least: least === length ? ZERO : least,
    greatest: greatest === length ? ZERO : greatest,
    slack,
  };
}

/** Whether something in a node changes a quantity, or may. The proof asks it again and again about the same nodes. */
export function changedIn(
  changesOf: (quantity: Quantity) => readonly Change[] | undefined,
): (node: ts.Node, quantity: Quantity) => boolean {
  const known = new Map<Quantity, Map<ts.Node, boolean>>();
  return (node, quantity) => {
    if (!known.has(quantity)) known.set(quantity, new Map());
    const answers = known.get(quantity)!;
    if (!answers.has(node))
      answers.set(node, changesOf(quantity)?.some((change) => isInside(change.node, node)) !== false);
    return answers.get(node)!;
  };
}
