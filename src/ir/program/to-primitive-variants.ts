// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7777) The variants of OrdinaryToPrimitive (§7.1.1.1, `ordinary-to-primitive.ts`) a program shares: one per
 * receiver and hint whose algorithm differs. Written out at every conversion site, the algorithm was most of a module
 * that converts often. A site now calls the variant's helper symbol, and the program holds one function per variant
 * its sites call (`src/ir/to-primitive-helpers.ts`), whose body the dynamic-value legalization writes as the algorithm.
 */
import type { CarrierKind } from "./dynamic-value-kinds.js";

export interface ToPrimitiveVariant {
  /** Which of OrdinaryToPrimitive's two receivers the value is. */
  readonly receiver: "object" | "function";
  /** ToPrimitive's hint (§7.1.1): `string` for ToString, `number` for ToNumber and `default` for `+`. */
  readonly hint: "string" | "number" | "default";
}

/**
 * The hints whose algorithm is a receiver's own. `default` reads the methods in `number`'s order, so an object's is
 * `number`'s; a function's differs in the answer of its source text, which ToNumber reads as NaN and `+` needs.
 */
const OWN_HINTS: Readonly<Record<ToPrimitiveVariant["receiver"], readonly ToPrimitiveVariant["hint"][]>> = {
  object: ["string", "number"],
  function: ["string", "number", "default"],
};

/** The variant that converts a value of the object kind `kind` under `hint`. */
export function toPrimitiveVariant(kind: CarrierKind, hint: ToPrimitiveVariant["hint"]): ToPrimitiveVariant {
  const receiver = kind === "function" ? "function" : "object";
  return { receiver, hint: OWN_HINTS[receiver].includes(hint) ? hint : "number" };
}

/** The name of a variant's function; its helper symbol is the name under the front end's `__ir` prefix. */
export const toPrimitiveName = ({ receiver, hint }: ToPrimitiveVariant): string => `__to_primitive_${receiver}_${hint}`;

/** The front end's helper symbol for a variant: a call of it converts its operand, a carrier value, to a primitive. */
export const toPrimitiveHelper = (variant: ToPrimitiveVariant): string => `__ir${toPrimitiveName(variant)}`;

const VARIANT_OF_HELPER = new Map(
  (Object.keys(OWN_HINTS) as ToPrimitiveVariant["receiver"][])
    .flatMap((receiver) => OWN_HINTS[receiver].map((hint): ToPrimitiveVariant => ({ receiver, hint })))
    .map((variant) => [toPrimitiveHelper(variant), variant]),
);

/** The variant a helper symbol converts by, if it is one. */
export const toPrimitiveVariantOfHelper = (symbol: string): ToPrimitiveVariant | undefined =>
  VARIANT_OF_HELPER.get(symbol);
