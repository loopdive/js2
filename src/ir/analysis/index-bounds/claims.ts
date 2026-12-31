// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9238) What the proof of an index says about variables and lengths at one place of the program. */
import type { ts } from "../../../ts-api.js";

/** Zero, the value of a variable or the length of an array. Each is one object, so that `===` compares them. */
export type Quantity =
  | { readonly kind: "zero" }
  /** A variable or parameter of the function. */
  | { readonly kind: "variable"; readonly declaration: ts.Declaration }
  | Length
  | Product;

/** The length of the array that the declaration allocates, or that a parameter holds. */
export interface Length {
  readonly kind: "length";
  readonly declaration: ts.VariableDeclaration | ts.ParameterDeclaration;
}

/** (#9337) Two or more factors multiplied. */
export interface Product {
  readonly kind: "product";
  readonly factors: readonly Linear[];
}

export const ZERO: Quantity = { kind: "zero" };

/** The value is `quantity + offset`. */
export interface Linear {
  readonly quantity: Quantity;
  readonly offset: number;
}

/**
 * `least <= greatest + slack`, unless one of the two is NaN. (#9337) A slack of `k - 0.5` stands for
 * `least < greatest + k`, which says more than `k` and less than `k - 1` unless both are integers.
 */
export interface OrderClaim {
  readonly kind: "order";
  readonly least: Quantity;
  readonly greatest: Quantity;
  readonly slack: number;
}

/** The variable holds a finite integer. */
export interface IntegerClaim {
  readonly kind: "integer";
  readonly variable: Quantity;
}

export type Claim = OrderClaim | IntegerClaim;

/** Whether a claim holds at the place that is asked about. */
export type Holds = (claim: Claim) => boolean;

export const quantitiesOf = (claim: Claim): readonly Quantity[] =>
  claim.kind === "integer" ? [claim.variable] : [claim.least, claim.greatest];

/** `claim` with other bounds of the same two quantities is the same question, asked more or less strictly. */
export const isAboutTheSame = (claim: Claim, other: Claim): boolean =>
  claim.kind === "integer"
    ? other.kind === "integer" && claim.variable === other.variable
    : other.kind === "order" && claim.least === other.least && claim.greatest === other.greatest;

/** Whether `claim` follows from `other`, a claim about the same quantities. */
export const followsFrom = (claim: Claim, other: Claim): boolean =>
  claim.kind === "integer" || claim.slack >= (other as OrderClaim).slack;

/** Factors that are integers make a product that is one. */
export const isWhole = (quantity: Quantity, holds: Holds): boolean =>
  quantity.kind === "product"
    ? quantity.factors.every((factor) => isWhole(factor.quantity, holds))
    : quantity.kind !== "variable" || holds({ kind: "integer", variable: quantity });

/** The slack of a claim about `v` that makes the claim with `slack` hold for `v + by`, which may have been rounded. */
export const slackBefore = (slack: number, by: number): number => (by === 0 ? slack : Math.floor(slack) - by);

/**
 * `claim` holds for the sum of its `shifted` side and `by`. Rounding moves a sum past a fraction, but not past an
 * integer, and sums of integers are exact.
 */
export function holdsForSum(claim: OrderClaim, shifted: "least" | "greatest", by: number, holds: Holds): boolean {
  const slack = slackBefore(claim.slack, shifted === "least" ? by : -by);
  if (!holds({ ...claim, slack })) return false;
  return by === 0 || isWhole(claim.least, holds) || isWhole(claim.greatest, holds);
}

/** No number vector gets as long: its elements take 8 bytes each, and a memory has at most 2^32. */
export const GREATEST_LENGTH = 2 ** 29;

/** The claim holds everywhere. */
export function isEvident(claim: Claim): boolean {
  if (claim.kind === "integer") return claim.variable === ZERO || claim.variable.kind === "length";
  const { least, greatest, slack } = claim;
  if (least === greatest) return slack >= 0;
  if (greatest.kind === "length") return least === ZERO && slack >= 0;
  return greatest === ZERO && least.kind === "length" && slack >= GREATEST_LENGTH;
}
