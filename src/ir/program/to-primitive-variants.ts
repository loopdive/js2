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
import { OBJECT_OPERATION_FUNCTIONS } from "./dynamic-object-operations.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, F64 } from "./dynamic-value-types.js";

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
/**
 * (#8363) §25.5.2.2 SerializeJSONProperty of a value under its key, with the serializer's stack of open containers
 * (`dynamic-json-stringify.ts`): a nested array or object re-enters it.
 */
export const JSON_SERIALIZE_HELPER = "__ir_json_serialize";
/** (#8628) {@link JSON_SERIALIZE_HELPER} with the holder, and the replacer and gap of the call. */
export const JSON_FORMAT_HELPER = "__ir_json_format";

const VARIANT_OF_HELPER = new Map(VARIANTS.map((variant) => [toPrimitiveHelper(variant), variant]));

/** The variant a helper symbol converts by, if it is one. */
export const toPrimitiveVariantOfHelper = (symbol: string): ToPrimitiveVariant | undefined =>
  VARIANT_OF_HELPER.get(symbol);

/** A function the program holds once, whose body the legalization writes: its name, its operands and its answer. */
export interface SharedFunction {
  readonly name: string;
  readonly parameters: readonly string[];
  readonly resultType: IrType;
}

const conversion = (name: string, resultType: IrType = CARRIER): SharedFunction => ({
  name,
  parameters: ["value"],
  resultType,
});

const SHARED_FUNCTIONS: ReadonlyMap<string, SharedFunction> = new Map<string, SharedFunction>([
  [NUMBER_FALLBACK_HELPER, conversion("__to_number_slow", F64)],
  [ARRAY_TO_LOCALE_STRING_HELPER, conversion("__array_to_locale_string")],
  [ARRAY_TO_STRING_HELPER, conversion("__array_to_string")],
  [JSON_SERIALIZE_HELPER, { name: "__json_serialize", parameters: ["value", "key", "stack"], resultType: CARRIER }],
  [
    JSON_FORMAT_HELPER,
    {
      name: "__json_format",
      parameters: ["value", "key", "stack", "holder", "replacer", "names", "gap", "indent"],
      resultType: CARRIER,
    },
  ],
  ...VARIANTS.map((variant) => [toPrimitiveHelper(variant), conversion(toPrimitiveName(variant))] as const),
  ...OBJECT_OPERATION_FUNCTIONS,
]);

/** The shared function a helper symbol names, if it names one. */
export const sharedFunction = (symbol: string): SharedFunction | undefined => SHARED_FUNCTIONS.get(symbol);

/** A conversion site's call of the shared helper `symbol` on `args`, into `result` of `resultType`. */
export function sharedConversionCall(
  instr: IrInstr,
  symbol: string,
  args: readonly IrValueId[],
  result: IrValueId,
  resultType: IrType,
): IrInstr {
  const site = instr.site === undefined ? {} : { site: instr.site };
  return { kind: "call", target: irRuntimeFuncRef(symbol), args, result, resultType, ...site };
}
