// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The functions a program's conversion and operator sites share, and the helper symbols their calls name. (#8474) A
 * dynamic operator's (`shared-operator-site.ts`) takes both operands; the others convert one value.
 *
 * (#7777) The variants of OrdinaryToPrimitive (§7.1.1.1, `ordinary-to-primitive.ts`) a program shares: one per
 * receiver and hint whose algorithm differs. Written out at every conversion site, the algorithm was most of a module
 * that converts often. A site now calls the variant's helper symbol, and the program holds one function per variant
 * its sites call (`src/ir/objects/shared-functions.ts`), whose body the dynamic-value legalization writes as the algorithm.
 * The table below also names the built-in algorithms that are shared by themselves: the joins of an Array, (#8363)
 * `JSON.stringify`, (#8575) the two `from`, (#8822) `super(…)` of a built-in, (#8829) the rare receivers of a sloppy
 * `this`, (#8909) the iteration of a spread and (#10001) the reads of primitives below a proxy; and it holds the families of (#8541) the object operations, (#8863) the member accesses with a computed
 * key and (#9122) the steps of an iteration.
 */
import {
  IR_DYN_ADD_FN,
  NUMERIC_OPERATORS,
  RELATIONAL_OPERATORS,
  UNARY_NUMERIC_OPERATORS,
} from "../../shared/contracts/dynamic-operator-helpers.js";
import { SHARED_OBJECT_OPERATION } from "./dynamic-object-operations.js";
import { SHARED_ELEMENT_OPERATION } from "./typed-array-element-keys.js";
import { SHARED_COLLECTION_FILL } from "./dynamic-shared-collection-fill.js";
import { SHARED_ITERATION } from "./dynamic-shared-iteration.js";
import { SHARED_MEMBER_ACCESS, SHARED_NAMED_WRITE } from "./dynamic-shared-member-access.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, F64, STRING } from "./dynamic-value-types.js";
import type { SharedFunction } from "./shared-function-family.js";

/**
 * A receiver of OrdinaryToPrimitive with a hint (§7.1.1: `string` for ToString, `number` for ToNumber, `default` for
 * `+`). Without a symbol protocol or (#8297) a Date, an ordinary object shares the numeric method order for default.
 * A custom method observes the exact hint. A function can also expose its source text, which ToNumber reads as NaN; the
 * relational operators and ToBigInt ask with hint `number` too, but read the text itself, so `order` is their
 * function's variant. (#9103) A proxy has none: what it is a proxy of answers its text.
 */
export type ToPrimitiveHint = "string" | "number" | "default" | "order";

export interface ToPrimitiveVariant {
  readonly receiver: "object" | "function" | "proxy";
  readonly hint: ToPrimitiveHint;
}

const VARIANTS: readonly ToPrimitiveVariant[] = [
  { receiver: "object", hint: "string" },
  { receiver: "object", hint: "number" },
  { receiver: "object", hint: "default" },
  { receiver: "function", hint: "string" },
  { receiver: "function", hint: "number" },
  { receiver: "function", hint: "default" },
  { receiver: "function", hint: "order" },
  { receiver: "proxy", hint: "string" },
  { receiver: "proxy", hint: "number" },
  { receiver: "proxy", hint: "default" },
];

/** The hint a program's own conversion method is asked with under `hint`. */
export const askedHint = (hint: ToPrimitiveHint) => (hint === "order" ? "number" : hint);

/**
 * The variant that converts a value of the object kind `kind` under `hint`. `hintsDefault`: the program tells the
 * default hint from the numeric one (a Symbol's `@@toPrimitive`, (#8297) a Date).
 */
export function toPrimitiveVariant(kind: CarrierKind, hint: ToPrimitiveHint, hintsDefault = false): ToPrimitiveVariant {
  if (kind === "function") return { receiver: "function", hint };
  const asked = askedHint(hint);
  const receiver = kind === "proxy" ? "proxy" : "object";
  return { receiver, hint: !hintsDefault && asked === "default" ? "number" : asked };
}

/** The name of a variant's function. */
export const toPrimitiveName = ({ receiver, hint }: ToPrimitiveVariant): string => `__to_primitive_${receiver}_${hint}`;

/** The front end's helper symbol for a variant: a call of it converts its operand, a carrier value, to a primitive. */
export const toPrimitiveHelper = ({ receiver, hint }: ToPrimitiveVariant): string =>
  `__ir_to_primitive_${receiver}_${hint}`;

/** Convert the program's remaining kinds after the primitive unbox test. */
export const NUMBER_FALLBACK_HELPER = "__ir_to_number_slow";
/** (#9220) Its sibling: ToString of the program's remaining kinds after a site's string test. */
export const STRING_FALLBACK_HELPER = "__ir_to_string_slow";

/**
 * (#8142) §23.1.3.36 Array.prototype.toString of an object, which OrdinaryToPrimitive of an array reaches: its join
 * loop is shared as the variants are (`dynamic-array-join.ts`).
 */
export const ARRAY_TO_STRING_HELPER = "__ir_array_to_string";
/** Locale conversion can re-enter itself through a nested array. */
export const ARRAY_TO_LOCALE_STRING_HELPER = "__ir_array_to_locale_string";
/** (#8424) RegExp.prototype.toString of an object, which every variant reaches in a program with a RegExp. */
export const REGEXP_TO_STRING_HELPER = "__ir_regexp_to_string";
/**
 * (#8363) §25.5.2.2 SerializeJSONProperty of a value under its key, with the serializer's stack of open containers
 * (`dynamic-json-stringify.ts`): a nested array or object re-enters it.
 */
export const JSON_SERIALIZE_HELPER = "__ir_json_serialize";
/** (#8628) {@link JSON_SERIALIZE_HELPER} with the holder, and the replacer and gap of the call. */
export const JSON_FORMAT_HELPER = "__ir_json_format";
/** (#9137) InternalizeJSONProperty of JSON.parse's reviver (`dynamic-json-parse.ts`): a nested member re-enters it. */
export const JSON_REVIVE_HELPER = "__ir_json_revive";
/** (#8474) The helper symbol of a dynamic operator's shared algorithm, which a site calls where an operand is no Number. */
export const sharedOperatorHelper = (helper: string): string => `${helper}_shared`;
export const SHARED_ADDITION_HELPER = sharedOperatorHelper(IR_DYN_ADD_FN);

/** (#8835) `==`'s shared algorithm, which a site that may convert an object calls where an operand is no Number. */
export const SHARED_LOOSE_EQUALITY_HELPER = "__ir_dyn_loose_eq_shared";

/** The helper symbol of the shared function that constructs with so many arguments: the callee, then the arguments. */
export const CONSTRUCT_HELPER = "__ir_construct:";
/** (#9328) {@link CONSTRUCT_HELPER} of a callee that is no source function. */
export const CONSTRUCT_OTHER_HELPER = "__ir_construct_other:";
/** (#9073) CreateDataPropertyOrThrow of an element on an object that may be a proxy: the object, the index, the value. */
export const CREATE_INDEX_HELPER = "__ir_create_index_or_throw";

/** (#8575) `Array.from` and `%TypedArray%.from` of a constructor, the source, the mapper and its `this`. */
export const ARRAY_FROM_HELPER = "__ir_array_from";
export const TYPED_ARRAY_FROM_HELPER = "__ir_typed_array_from";
/** (#9778) AsyncFunctionStart of a coroutine (`dynamic-async-functions.ts`). */
export const START_COROUTINE_HELPER = "__ir_start_coroutine";
/** The iteration of a spread: the array, the index of its next element, which it answers advanced, and the iterable. */
export const APPEND_ITERATED_HELPER = "__ir_append_iterated";
/** (#8822) `super(…)` of a built-in parent: the parent, the new object's prototype and the argument vector. */
export const SUPER_BUILTIN_HELPER = "__ir_super_builtin";

/** (#9009) IterableToList of a value: its list, or itself where it has no `@@iterator`. */
export const ITERABLE_LIST_HELPER = "__ir_iterable_list";
/** (#9009) Construct(target, list, newTarget) over an argument vector, after the checks of both constructors. */
export const CONSTRUCT_LIST_HELPER = "__ir_construct_list";

/** (#8829) The `this` sloppy code binds for a receiver that is no ordinary object (`dynamic-this-binding.ts`). */
export const BIND_THIS_HELPER = "__ir_bind_this";
/** (#10001) [[Get]] of a primitive on its realm object, which may have a proxy above it. */
export const PRIMITIVE_GET_HELPER = "__ir_primitive_get";

const VARIANT_OF_HELPER = new Map(VARIANTS.map((variant) => [toPrimitiveHelper(variant), variant]));

/** The variant a helper symbol converts by, if it is one. */
export const toPrimitiveVariantOfHelper = (symbol: string): ToPrimitiveVariant | undefined =>
  VARIANT_OF_HELPER.get(symbol);

const VALUE: readonly string[] = ["value"];
const FROM: readonly string[] = ["constructor", "items", "mapfn", "thisArg"];
const OPERANDS: readonly string[] = ["left", "right"];
/** (#8378) The rows of the operators of one arity. Without a `result` type they answer a carrier value. */
const operatorRows = (
  operators: object,
  parameters: readonly string[],
  family = "__numeric_",
  result?: SharedFunction["result"],
): [string, SharedFunction][] =>
  Object.values(operators).map(({ helper }: { readonly helper: string }) => [
    sharedOperatorHelper(helper),
    { name: helper.replace("__ir_dyn_", family), parameters, result },
  ]);
const SHARED_CONVERSIONS: ReadonlyMap<string, SharedFunction> = new Map([
  [SHARED_LOOSE_EQUALITY_HELPER, { name: "__loose_equals", parameters: ["left", "right"], result: BOOLEAN }],
  [NUMBER_FALLBACK_HELPER, { name: "__to_number_slow", parameters: VALUE, result: F64 }],
  [STRING_FALLBACK_HELPER, { name: "__to_string_slow", parameters: VALUE, result: STRING }],
  [ARRAY_TO_LOCALE_STRING_HELPER, { name: "__array_to_locale_string", parameters: VALUE }],
  [ARRAY_TO_STRING_HELPER, { name: "__array_to_string", parameters: VALUE }],
  [REGEXP_TO_STRING_HELPER, { name: "__regexp_to_string", parameters: VALUE }],
  [JSON_SERIALIZE_HELPER, { name: "__json_serialize", parameters: ["value", "key", "stack"] }],
  [
    JSON_FORMAT_HELPER,
    { name: "__json_format", parameters: ["value", "key", "stack", "holder", "replacer", "names", "gap", "indent"] },
  ],
  [JSON_REVIVE_HELPER, { name: "__json_revive", parameters: ["holder", "key", "record", "reviver"] }],
  [ARRAY_FROM_HELPER, { name: "__array_from", parameters: FROM }],
  [TYPED_ARRAY_FROM_HELPER, { name: "__typed_array_from", parameters: FROM }],
  [
    APPEND_ITERATED_HELPER,
    {
      name: "__append_iterated",
      parameters: ["array", "index", "iterable"],
      parameterTypes: new Map([["index", F64]]),
      result: F64,
    },
  ],
  [
    CREATE_INDEX_HELPER,
    {
      name: "__create_index_or_throw",
      parameters: ["object", "index", "value"],
      parameterTypes: new Map([["index", F64]]),
    },
  ],
  [SUPER_BUILTIN_HELPER, { name: "__super_builtin", parameters: ["parent", "prototype", "args"] }],
  [
    CONSTRUCT_LIST_HELPER,
    { name: "__construct_list", parameters: ["target", "args", "newTarget"], realmOfParameter: 0 },
  ],
  [START_COROUTINE_HELPER, { name: "__start_coroutine", parameters: VALUE }],
  [ITERABLE_LIST_HELPER, { name: "__iterable_list", parameters: VALUE }],
  [BIND_THIS_HELPER, { name: "__bind_this", parameters: VALUE }],
  [PRIMITIVE_GET_HELPER, { name: "__primitive_get", parameters: ["object", "key", "receiver"], isForRareCase: true }],
  [SHARED_ADDITION_HELPER, { name: "__dynamic_add", parameters: OPERANDS }],
  ...VARIANTS.map((variant): [string, SharedFunction] => [
    toPrimitiveHelper(variant),
    { name: toPrimitiveName(variant), parameters: VALUE },
  ]),
  ...operatorRows(NUMERIC_OPERATORS, OPERANDS),
  ...operatorRows(UNARY_NUMERIC_OPERATORS, VALUE),
  ...operatorRows(RELATIONAL_OPERATORS, OPERANDS, "__compare_", BOOLEAN),
  ...SHARED_OBJECT_OPERATION.functions,
  ...SHARED_ELEMENT_OPERATION.functions,
  ...SHARED_MEMBER_ACCESS.functions,
  ...SHARED_NAMED_WRITE.functions,
  ...SHARED_COLLECTION_FILL.functions,
  ...SHARED_ITERATION.functions,
]);

/** The shared conversion a helper symbol names, if it names one. ToNumber's slow arms answer a Number. */
export const sharedConversionFunction = (symbol: string): SharedFunction | undefined => SHARED_CONVERSIONS.get(symbol);
