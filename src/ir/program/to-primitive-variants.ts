// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7777) The variants of OrdinaryToPrimitive (§7.1.1.1, `ordinary-to-primitive.ts`) a program shares: one per
 * receiver and hint whose algorithm differs. Written out at every conversion site, the algorithm was most of a module
 * that converts often. A site now calls the variant's helper symbol, and the program holds one function per variant
 * its sites call (`src/ir/objects/to-primitive-helpers.ts`), whose body the dynamic-value legalization writes as the algorithm.
 */
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";

/**
 * A receiver of OrdinaryToPrimitive with a hint (§7.1.1: `string` for ToString, `number` for ToNumber, `default` for
 * `+`). Without a symbol protocol, an ordinary object shares the numeric method order for default.
 * A custom method observes the exact hint. A function can also expose its source text.
 */
export interface ToPrimitiveVariant {
  readonly receiver: "object" | "function";
  readonly hint: "string" | "number" | "default";
}

const VARIANTS: readonly ToPrimitiveVariant[] = [
  { receiver: "object", hint: "string" },
  { receiver: "object", hint: "number" },
  { receiver: "object", hint: "default" },
  { receiver: "function", hint: "string" },
  { receiver: "function", hint: "number" },
  { receiver: "function", hint: "default" },
];

/** The variant that converts a value of the object kind `kind` under `hint`. */
export function toPrimitiveVariant(
  kind: CarrierKind,
  hint: "string" | "number" | "default",
  exotic = false,
): ToPrimitiveVariant {
  if (kind === "function") return { receiver: "function", hint };
  return { receiver: "object", hint: !exotic && hint === "default" ? "number" : hint };
}

/** The name of a variant's function. */
export const toPrimitiveName = ({ receiver, hint }: ToPrimitiveVariant): string => `__to_primitive_${receiver}_${hint}`;

/** The front end's helper symbol for a variant: a call of it converts its operand, a carrier value, to a primitive. */
export const toPrimitiveHelper = ({ receiver, hint }: ToPrimitiveVariant): string =>
  `__ir_to_primitive_${receiver}_${hint}`;

/** Convert the program's remaining kinds after the primitive unbox test. */
export const NUMBER_FALLBACK_HELPER = "__ir_to_number_slow";

/**
 * (#8142) §23.1.3.36 Array.prototype.toString of an object, which OrdinaryToPrimitive of an array reaches: its join
 * loop is shared as the variants are (`dynamic-array-join.ts`).
 */
export const ARRAY_TO_STRING_HELPER = "__ir_array_to_string";
/** Locale conversion can re-enter itself through a nested array. */
export const ARRAY_TO_LOCALE_STRING_HELPER = "__ir_array_to_locale_string";
/** (#8424) RegExp.prototype.toString of an object, which every variant reaches in a program with a RegExp. */
export const REGEXP_TO_STRING_HELPER = "__ir_regexp_to_string";

const VARIANT_OF_HELPER = new Map(VARIANTS.map((variant) => [toPrimitiveHelper(variant), variant]));

/** The variant a helper symbol converts by, if it is one. */
export const toPrimitiveVariantOfHelper = (symbol: string): ToPrimitiveVariant | undefined =>
  VARIANT_OF_HELPER.get(symbol);

/**
 * The shared function a helper symbol names, if it names one: the function's name, and whether it answers a Number
 * (ToNumber's slow arms) rather than a carrier.
 */
export function sharedConversionFunction(
  symbol: string,
): { readonly name: string; readonly number: boolean } | undefined {
  if (symbol === NUMBER_FALLBACK_HELPER) return { name: "__to_number_slow", number: true };
  if (symbol === ARRAY_TO_LOCALE_STRING_HELPER) return { name: "__array_to_locale_string", number: false };
  if (symbol === ARRAY_TO_STRING_HELPER) return { name: "__array_to_string", number: false };
  if (symbol === REGEXP_TO_STRING_HELPER) return { name: "__regexp_to_string", number: false };
  const variant = VARIANT_OF_HELPER.get(symbol);
  return variant && { name: toPrimitiveName(variant), number: false };
}

/** A conversion site's call of the shared helper `symbol` on `value`, into `result` of `resultType`. */
export function sharedConversionCall(
  instr: IrInstr,
  symbol: string,
  value: IrValueId,
  result: IrValueId,
  resultType: IrType,
): IrInstr {
  const site = instr.site === undefined ? {} : { site: instr.site };
  return { kind: "call", target: irRuntimeFuncRef(symbol), args: [value], result, resultType, ...site };
}
