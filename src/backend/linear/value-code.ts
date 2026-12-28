// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) Encoding and decoding of `JSValue`s, as `JS_MKPTR`, `JS_NewFloat64` and their readers do it, and (#8647) the
// denser encoding of a closed module.
//
// (#8427) A double is boxed without looking at it. That is sound because no NaN of a lowered program reads as a tagged
// value: a constant's NaN has no payload, arithmetic yields the canonical NaN or passes an operand's payload on, the
// instructions that make a NaN from foreign bits go through `canonicalNan` or `plainNan`, and what a host passes to an
// exported function goes through `hostNumber`.

import type { Instr } from "../../wasm/model/instructions.js";
import type { RecordRole } from "../../wasm/model/record-roles.js";
import { JS_FLOAT64_ADDEND, JS_FLOAT64_TEST, JS_NULL, JS_TAG, jsValue } from "../../shared/contracts/quickjs-layout.js";
import { HEADER_TYPE, load } from "./record-layout.js";
import { get, I64, i32, i64, op, set, tee, when } from "./emit.js";

/** The numbers from `first` to `last`, both included. */
export interface Interval {
  readonly first: number;
  readonly last: number;
}

/** What a module may choose for itself when no `JSValue` leaves or enters it. */
export interface ValueEncoding {
  /** The bits of null. */
  readonly nil: bigint;
  /** How many tags behind the ordinary ones are record types. A double's bits must not read as one of them. */
  readonly recordTags: number;
  /** A small integer. A value has 31 bits, as in `ref.i31`: bit 31 is dropped before equality can observe it. */
  readonly integer: {
    /** `[i32] -> [jsvalue]`. */
    box(): Instr[];
    /** `[jsvalue] -> [i32]`; the value is a small integer. */
    unbox(): Instr[];
    /** `[jsvalue] -> [i32]`. */
    test(): Instr[];
    /** What `box` makes of a constant. */
    constant(value: number): bigint;
  };
}

/** The encoding a host can read: QuickJS's null, and the sign-extended integer under JS_TAG.INT, which is zero. */
export const PUBLIC_ENCODING: ValueEncoding = {
  nil: JS_NULL,
  recordTags: 0,
  integer: {
    box: () => [i32(1), op("i32.shl"), i32(1), op("i32.shr_s"), op("i64.extend_i32_u")],
    unbox: () => [op("i32.wrap_i64")],
    test: () => [i64(1n << 32n), op("i64.lt_u")],
    constant: (value) => jsValue(JS_TAG.INT, (value << 1) >> 1),
  },
};

/**
 * The encoding of a closed module. Null is zero, so memory that was never written holds null. An integer has bits 0..30
 * in bits 1..31 and bit 0 set, which tells integer zero from null. As many tags as decode to noncanonical quiet NaNs
 * name record types.
 */
export const PRIVATE_ENCODING: ValueEncoding = {
  nil: 0n,
  recordTags: 1 << 16,
  integer: {
    box: () => [i32(1), op("i32.shl"), i32(1), op("i32.or"), op("i64.extend_i32_u")],
    unbox: () => [op("i32.wrap_i64"), i32(1), op("i32.shr_s")],
    // The integers are the interval from one. Subtracting one wraps null past the unsigned upper bound.
    test: () => [i64(1n), op("i64.sub"), i64(0xffffffffn), op("i64.lt_u")],
    constant: (value) => jsValue(JS_TAG.INT, (value << 1) | 1),
  },
};

export type Primitive = Extract<RecordRole, "number" | "boolean">;

/** `[address] -> [jsvalue]`; an address that may be null goes through an i32 scratch local. */
export function boxAddress(tag: number, nullable?: { readonly scratch: number; readonly nil: bigint }): Instr[] {
  const tagged = [op("i64.extend_i32_u"), i64(jsValue(tag, 0)), op("i64.or")];
  if (!nullable) return tagged;
  return [tee(nullable.scratch), ...tagged, i64(nullable.nil), get(nullable.scratch), op("select")];
}
/** The same where the reference may be to a subtype of its declared type, whose tag only the block header names. */
export function boxSubtype(scratch: number, nil?: bigint): Instr[] {
  const box = [
    get(scratch),
    ...load(HEADER_TYPE),
    op("i64.extend_i32_u"),
    i64(32n),
    op("i64.shl"),
    get(scratch),
    op("i64.extend_i32_u"),
    op("i64.or"),
  ];
  return nil === undefined ? [set(scratch), ...box] : [tee(scratch), when(box, [i64(nil)], I64)];
}

/** `[jsvalue] -> [address]`: the low word. */
export const unboxAddress = (): Instr[] => [op("i32.wrap_i64")];

/** `[jsvalue] -> [i32]`. */
export const isNull = ({ nil }: ValueEncoding): Instr[] => (nil === 0n ? [op("i64.eqz")] : [i64(nil), op("i64.eq")]);

const CANONICAL_NAN = 0x7ff8000000000000n;

/** `[jsvalue] -> [i32]`: the tags of a double are behind all others. */
const isNumber = ({ recordTags }: ValueEncoding): Instr[] => [
  i64(JS_FLOAT64_TEST.addend),
  op("i64.add"),
  i64(JS_FLOAT64_TEST.least + (BigInt(recordTags) << 32n)),
  op("i64.ge_u"),
];

/** `[jsvalue] -> [i32]`: the tag lies in `[first, last]`. */
export function hasTag(first: number, last = first): Instr[] {
  const tag = [i64(32n), op("i64.shr_u"), op("i32.wrap_i64")];
  if (first === last) return [...tag, i32(first), op("i32.eq")];
  return [...tag, i32(first), op("i32.sub"), i32(last - first), op("i32.le_u")];
}

/** The tags whose payload is the address of an object that can move: that of `undefined` is in the static data. */
const addressTags = ({ recordTags }: ValueEncoding): Interval[] => [
  { first: JS_TAG.STRING, last: JS_TAG.OBJECT },
  ...(recordTags ? [{ first: JS_TAG.FLOAT64, last: JS_TAG.FLOAT64 + recordTags - 1 }] : []),
];
/** `[] -> [i32]`: whether the `JSValue` in `local` holds an address. */
export const isAddress = (encoding: ValueEncoding, local: number): Instr[] =>
  addressTags(encoding).flatMap(({ first, last }, index) => [
    get(local),
    ...hasTag(first, last),
    ...(index ? [op("i32.or")] : []),
  ]);
/** Whether a value that is known while compiling holds an address, which may be that of `undefined`. */
export function holdsAddress(encoding: ValueEncoding, value: bigint): boolean {
  const tag = Number(value >> 32n);
  return tag === JS_TAG.UNDEFINED || addressTags(encoding).some(({ first, last }) => first <= tag && tag <= last);
}

/** For each value without a record: `[field] -> [jsvalue]`, `[jsvalue] -> [field]` and `[jsvalue] -> [i32]`. */
export const PRIMITIVES: Readonly<
  Record<Primitive, { box(): Instr[]; unbox(): Instr[]; test(encoding: ValueEncoding): Instr[] }>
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
export function canonicalNan(encoding: ValueEncoding, scratch: number): Instr[] {
  const positive = [tee(scratch), i64(0x7fffffffffffffffn), op("i64.and")];
  const quiet = [i64(0x0008000000000000n), op("i64.or")];
  const boxed = [i64(JS_FLOAT64_ADDEND), op("i64.sub")];
  return [...positive, ...quiet, ...boxed, ...isNumber(encoding), when([get(scratch)], [i64(CANONICAL_NAN)], I64)];
}

/**
 * (#10028) `[f64] -> [f64]`: every NaN becomes the canonical one, also those that read as no tagged value. That takes a
 * comparison and a `select` instead of the ten instructions that look at the bits, in each read of a float32.
 */
export const plainNan = (scratch: number): Instr[] => [
  tee(scratch),
  { op: "f64.const", value: NaN },
  get(scratch),
  get(scratch),
  op("f64.eq"),
  op("select"),
];
