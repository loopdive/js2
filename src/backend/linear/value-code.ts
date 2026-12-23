// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) Encoding and decoding of `JSValue`s, as `JS_MKPTR`, `JS_NewFloat64` and their readers do it.
//
// (#8427) A double is boxed without looking at it. That is sound because no NaN of a lowered program reads as a tagged
// value: arithmetic yields the canonical NaN or passes an operand's payload on, the instructions that make a NaN from foreign bits
// go through `canonicalNan`, and what a host passes to an exported function goes through `hostNumber`.

import type { Instr } from "../../wasm/model/instructions.js";
import { JS_FLOAT64_ADDEND, JS_FLOAT64_TEST, JS_TAG, jsValue } from "../../shared/contracts/quickjs-layout.js";
import { PRIVATE_TAG_COUNT, type Primitive } from "./declared-types.js";
import { HEADER_TYPE, load } from "./record-layout.js";
import { get, I64, i32, i64, op, set, tee, when } from "./emit.js";

/** `[address] -> [jsvalue]`; a nullable address goes through an i32 scratch local. */
export function boxAddress(tag: number, nullable?: { readonly scratch: number; readonly nil: bigint }): Instr[] {
  const tagged = [op("i64.extend_i32_u"), i64(jsValue(tag, 0)), op("i64.or")];
  if (!nullable) return tagged;
  return [tee(nullable.scratch), ...tagged, i64(nullable.nil), get(nullable.scratch), op("select")];
}
/** A supertype alone cannot identify the concrete tag. Read the immutable header once at boxing. */
export function boxSubtype(address: number, nullable: boolean, nil: bigint): Instr[] {
  const box = [
    get(address),
    ...load(HEADER_TYPE),
    i32(JS_TAG.FLOAT64),
    op("i32.add"),
    op("i64.extend_i32_u"),
    i64(32n),
    op("i64.shl"),
    get(address),
    op("i64.extend_i32_u"),
    op("i64.or"),
  ];
  return nullable ? [tee(address), when(box, [i64(nil)], I64)] : [set(address), ...box];
}

/** `[jsvalue] -> [address]`: the low word. */
export const unboxAddress = (): Instr[] => [op("i32.wrap_i64")];

/**
 * Drop bit 31 before equality can observe it, as ref.i31 does. Public values
 * carry the sign-extended payload under JS_TAG.INT. Private values keep
 * bits 0..30 in bits 1..31 and set bit 0 to distinguish integer zero from null.
 */
export const boxInteger = (privateTags: boolean): Instr[] => [
  i32(1),
  op("i32.shl"),
  i32(1),
  privateTags ? op("i32.or") : op("i32.shr_s"),
  op("i64.extend_i32_u"),
];
/** What `boxInteger` makes of a constant. */
export const boxedInteger = (value: number, privateTags: boolean): bigint =>
  jsValue(JS_TAG.INT, privateTags ? (value << 1) | 1 : (value << 1) >> 1);
export const unboxInteger = (privateTags: boolean): Instr[] =>
  privateTags ? [op("i32.wrap_i64"), i32(1), op("i32.shr_s")] : [op("i32.wrap_i64")];

/** The private interval starts at one. Subtracting one wraps null past the unsigned upper bound. */
export const isInteger = (privateTags: boolean): Instr[] =>
  privateTags ? [i64(1n), op("i64.sub"), i64(0xffffffffn), op("i64.lt_u")] : [i64(1n << 32n), op("i64.lt_u")];
export const isNull = (nil: bigint): Instr[] => (nil === 0n ? [op("i64.eqz")] : [i64(nil), op("i64.eq")]);

const CANONICAL_NAN = 0x7ff8000000000000n;

const isNumber = (privateTags: boolean): Instr[] => [
  i64(JS_FLOAT64_TEST.addend),
  op("i64.add"),
  i64(JS_FLOAT64_TEST.least + (privateTags ? BigInt(PRIVATE_TAG_COUNT) << 32n : 0n)),
  op("i64.ge_u"),
];

/** `[jsvalue] -> [i32]`: the tag lies in `[first, last]`. */
export function hasTag(first: number, last = first): Instr[] {
  const tag = [i64(32n), op("i64.shr_u"), op("i32.wrap_i64")];
  if (first === last) return [...tag, i32(first), op("i32.eq")];
  return [...tag, i32(first), op("i32.sub"), i32(last - first), op("i32.le_u")];
}

/** `[jsvalue] -> [i32]`: the payload is the address of an object. The one `undefined` is part of the static data. */
export const isAddress = (local: number, privateTags: boolean): Instr[] => [
  ...hasTag(JS_TAG.STRING, -1),
  ...(privateTags ? [get(local), ...hasTag(JS_TAG.FLOAT64, JS_TAG.FLOAT64 + PRIVATE_TAG_COUNT - 1), op("i32.or")] : []),
];

/** For each value without a record: `[field] -> [jsvalue]`, `[jsvalue] -> [field]` and `[jsvalue] -> [i32]`. */
export const PRIMITIVES: Readonly<
  Record<Primitive, { box(): Instr[]; unbox(): Instr[]; test(privateTags: boolean): Instr[] }>
> = {
  number: {
    box: () => [op("i64.reinterpret_f64"), i64(JS_FLOAT64_ADDEND), op("i64.sub")],
    unbox: () => [i64(JS_FLOAT64_ADDEND), op("i64.add"), op("f64.reinterpret_i64")],
    test: isNumber,
  },
  boolean: {
    box: () => boxAddress(JS_TAG.BOOL),
    unbox: unboxAddress,
    test: () => hasTag(JS_TAG.BOOL),
  },
};

/** Makes a NaN the host passed for the parameter `index` the canonical one. */
export const hostNumber = (index: number): Instr[] => [
  get(index),
  get(index),
  op("f64.ne"),
  when([{ op: "f64.const", value: NaN }, set(index)]),
];

/**
 * `[bits of a double] -> [bits]`: a NaN whose payload would read as a tagged value becomes the canonical one. Arithmetic
 * may still change the sign of a NaN and make it quiet, so the payload counts whatever these two bits are.
 */
export function canonicalNan(scratch: number, privateTags: boolean): Instr[] {
  const positive = [tee(scratch), i64(0x7fffffffffffffffn), op("i64.and")];
  const quiet = [i64(0x0008000000000000n), op("i64.or")];
  const boxed = [i64(JS_FLOAT64_ADDEND), op("i64.sub")];
  return [...positive, ...quiet, ...boxed, ...isNumber(privateTags), when([get(scratch)], [i64(CANONICAL_NAN)], I64)];
}
