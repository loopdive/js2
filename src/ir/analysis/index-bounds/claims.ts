// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9238) What the proof of an index says about variables and lengths at one place of the program. */
import type { ts } from "../../../ts-api.js";

/** Zero, the value of a variable or the length of an array. Each is one object, so that `===` compares them. */
export type Quantity =
  | { readonly kind: "zero" }
  /** A variable or parameter of the function, and the length of the array a declaration allocates. */
  | { readonly kind: "variable" | "length"; readonly declaration: ts.Declaration };

export const ZERO: Quantity = { kind: "zero" };

/** `least <= greatest + slack`, unless one of the two is NaN. */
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

/** No number vector gets as long: its elements take 8 bytes each, and a memory has at most 2^32. */
export const GREATEST_LENGTH = 2 ** 29;

/** The claim holds everywhere. */
export function isEvident(claim: Claim): boolean {
  if (claim.kind === "integer") return claim.variable.kind !== "variable";
  const { least, greatest, slack } = claim;
  if (least === greatest) return slack >= 0;
  if (greatest.kind === "length") return least === ZERO && slack >= 0;
  return greatest === ZERO && least.kind === "length" && slack >= GREATEST_LENGTH;
}
