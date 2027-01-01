// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9115, #9151) The keys and the lengths of a proven array (`proven-array-forms.ts`): which of them the vector has, and
 * which only the second array can have.
 */
import { emitRelativePlace } from "../array-methods/relative-index.js";
import { emitIsExactIndex } from "../arrays/array-element-lowering.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { F64, I32, OPTIONAL_NUMBER } from "./sealed-shapes.js";
import { fromContent, intoContent, numberOf } from "./sealed-values.js";

/** Longer arrays keep the elements behind this index in the second array: 64 MiB of holes are the most a write makes. */
export const VECTOR_LIMIT = 1 << 23;

export const word = (builder: IrFunctionBuilder, value: number): IrValueId =>
  builder.emitConst({ kind: "i32", value }, I32);

export const number = (builder: IrFunctionBuilder, value: number): IrValueId =>
  builder.emitConst({ kind: "f64", value }, F64);

/** `key` as a word, and a test whether that is the index the key names and lies below `end`. */
export function indexBelow(builder: IrFunctionBuilder, key: IrValueId, end: (index: IrValueId) => IrValueId) {
  const index = builder.emitUnary("i32.trunc_sat_f64_s", key, I32);
  if (builder.int32s.wordOf(key) !== undefined) return { index, isBelow: end(index) };
  return { index, isBelow: builder.emitBinary("i32.and", emitIsExactIndex(index, key, builder), end(index), I32) };
}

/** `length` as a word, and a test whether that is the length it names and the vector, up to `longest`, may get so long. */
export const lengthInVector = (builder: IrFunctionBuilder, length: IrValueId, longest: IrValueId) =>
  indexBelow(builder, length, (at) => builder.emitBinary("i32.le_u", at, longest, I32));

/** ToLength of a number, but for the upper end, where making the array throws in any case. */
export function asLength(builder: IrFunctionBuilder, value: IrValueId): IrValueId {
  const isPositive = builder.emitBinary("f64.gt", value, number(builder, 0), I32);
  return builder.emitSelect(isPositive, builder.emitUnary("f64.trunc", value, F64), number(builder, 0), F64);
}

/** The key of an access: as a number, which a hole stands for undefined in, and as a value for the generic operations. */
export interface ElementKey {
  readonly number: IrValueId;
  readonly generic: () => IrValueId;
}

/**
 * The generic operations run rarely. As a value that may be undefined, the key gives them one call and not the code for an
 * integer index beside it, which would make every loop around an access several times as long.
 */
export function numberKey(builder: IrFunctionBuilder, key: IrValueId): ElementKey {
  const generic = () => fromContent(builder, intoContent(builder, key, OPTIONAL_NUMBER), OPTIONAL_NUMBER);
  return { number: key, generic };
}

/** The key of an i32 index. */
export const placeKey = (builder: IrFunctionBuilder, place: IrValueId): ElementKey =>
  numberKey(builder, builder.emitUnary("f64.convert_i32_s", place, F64));

export const isNumberAlone = (builder: IrFunctionBuilder, value: IrValueId): boolean =>
  builder.typeOf(builder.boxOperand(value) ?? value).kind !== "dynamic";

/** The site's `value` as a key, which is a number or undefined. */
export function elementKey(builder: IrFunctionBuilder, value: IrValueId): ElementKey {
  if (isNumberAlone(builder, value)) return numberKey(builder, numberOf(builder, value, false));
  const content = intoContent(builder, value, OPTIONAL_NUMBER);
  return {
    number: content,
    generic: () => fromContent(builder, content, OPTIONAL_NUMBER),
  };
}

export const lengthKey = (builder: IrFunctionBuilder): IrValueId =>
  builder.emitBox(builder.emitStringConst("length"), irDynamic(JS_TAG_IDS.String));

/** The places from the first to the second of `bounds`, as `slice` reads them: all of the `length`, where none is given. */
export function relativeRange(builder: IrFunctionBuilder, bounds: readonly IrValueId[], length: IrValueId) {
  const [start = number(builder, 0), end = length] = bounds.map((bound) => {
    const from = emitRelativePlace(builder, bound, () => length);
    return builder.emitSelect(builder.emitBinary("f64.lt", from, length, I32), from, length, F64);
  });
  return { start, end };
}
