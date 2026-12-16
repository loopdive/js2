// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7777) The variants of OrdinaryToPrimitive (§7.1.1.1, `ordinary-to-primitive.ts`) a program shares: one per
 * receiver and hint whose algorithm differs. Written out at every conversion site, the algorithm was most of a module
 * that converts often. A site now calls the variant's helper symbol, and the program holds one function per variant
 * its sites call (`src/ir/to-primitive-helpers.ts`), whose body the dynamic-value legalization writes as the algorithm.
 */
import type { CarrierKind } from "./dynamic-value-kinds.js";

/**
 * A receiver of OrdinaryToPrimitive with a hint (§7.1.1: `string` for ToString, `number` for ToNumber, `default` for
 * `+`) whose algorithm is its own. `default` reads the methods in `number`'s order, so an object's is `number`'s; a
 * function's differs in the answer of its source text, which ToNumber reads as NaN and `+` needs.
 */
export type ToPrimitiveVariant =
  | { readonly receiver: "object"; readonly hint: "string" | "number" }
  | { readonly receiver: "function"; readonly hint: "string" | "number" | "default" };

const VARIANTS: readonly ToPrimitiveVariant[] = [
  { receiver: "object", hint: "string" },
  { receiver: "object", hint: "number" },
  { receiver: "function", hint: "string" },
  { receiver: "function", hint: "number" },
  { receiver: "function", hint: "default" },
];

/** The variant that converts a value of the object kind `kind` under `hint`. */
export function toPrimitiveVariant(kind: CarrierKind, hint: "string" | "number" | "default"): ToPrimitiveVariant {
  if (kind === "function") return { receiver: "function", hint };
  return { receiver: "object", hint: hint === "string" ? "string" : "number" };
}

/** The name of a variant's function. */
export const toPrimitiveName = ({ receiver, hint }: ToPrimitiveVariant): string => `__to_primitive_${receiver}_${hint}`;

/** The front end's helper symbol for a variant: a call of it converts its operand, a carrier value, to a primitive. */
export const toPrimitiveHelper = ({ receiver, hint }: ToPrimitiveVariant): string =>
  `__ir_to_primitive_${receiver}_${hint}`;

/** Convert the program's remaining kinds after the primitive unbox test. */
export const NUMBER_FALLBACK_HELPER = "__ir_to_number_slow";

const VARIANT_OF_HELPER = new Map(VARIANTS.map((variant) => [toPrimitiveHelper(variant), variant]));

/** The variant a helper symbol converts by, if it is one. */
export const toPrimitiveVariantOfHelper = (symbol: string): ToPrimitiveVariant | undefined =>
  VARIANT_OF_HELPER.get(symbol);
