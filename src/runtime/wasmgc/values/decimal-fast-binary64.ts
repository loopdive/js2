// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8959) The correctly rounded binary64 of `mantissa · 10^exponent` in 64-bit arithmetic, for nearly every decimal a
 * program holds; NaN where the arithmetic cannot tell the rounding, and the exact `decimalFromSpan` answers.
 *
 * Two ways: a mantissa and a power that a double holds exactly take one rounded operation (Clinger 1990). Otherwise
 * the leading 64 bits of `mantissa · 10^r · 10^(27q)` come from two high multiplications, whose error is a few units
 * (Loitsch 2010, as in V8's `DiyFpStrtod`): the rounding is known unless the bits below the double are that close to
 * one half.
 */
import type { ValType } from "../../../wasm/model/instructions.js";
import type { ArrayTypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { DecimalScale } from "./decimal-scale-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

/** The table: 5^0 … 5^26, exact, then the leading 64 bits of 10^(27q), rounded, from 10^-351 to 10^297. */
const SMALL_POWERS = 27;
const LEAST_POWER = -351;
const LARGE_POWERS = 25;
/** The exponents whose power stands in the table; below them the value is subnormal or zero. */
const LEAST_EXPONENT = -342;
const GREATEST_EXPONENT = 308;
/** The largest exponent of ten a double holds exactly. */
const EXACT_POWER = 22;
/** Where the scanners stop to accumulate digits: a larger mantissa may have lost some, less than one unit. */
export const DECIMAL_MANTISSA_LIMIT = 900_000_000_000_000_000n;
/** Bounds of the error in units of the 64-bit product: the multiplications', and with lost digits. */
const PRODUCT_ERROR = 8;
const LOST_DIGITS_ERROR = 32;

const bitLength = (value: bigint): number => value.toString(2).length;

/** The leading 64 bits of 10^power, rounded to nearest. */
function leadingBits(power: number): bigint {
  const scale = 10n ** BigInt(Math.abs(power));
  // 128 quotient bits or more leave the rounding of the first 64 to the exact remainder's sticky bit.
  const wide = power >= 0 ? scale << 128n : (1n << BigInt(bitLength(scale) + 128)) / scale;
  const dropped = BigInt(bitLength(wide) - 64);
  return (wide + (1n << (dropped - 1n))) >> dropped;
}

export const buildDecimalPowersArrayType = (): ArrayTypeDef => ({
  kind: "array",
  name: "DecimalPowers",
  element: { kind: "i64" },
  mutable: false,
});

export function buildDecimalPowersInitializer(type: number): NeutralInstr[] {
  const powers = [
    ...Array.from({ length: SMALL_POWERS }, (_, power) => 5n ** BigInt(power)),
    ...Array.from({ length: LARGE_POWERS }, (_, step) => leadingBits(LEAST_POWER + step * SMALL_POWERS)),
  ];
  return [
    ...powers.map((value): NeutralInstr => ({ op: "i64.const", value: BigInt.asIntN(64, value) })),
    { op: "sequence.new_fixed", type, length: powers.length },
  ];
}

const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const tee = (index: number): PlainInstr => ({ op: "local.tee", index });
const word = (value: number): PlainInstr => ({ op: "i32.const", value });
const wide = (value: bigint): PlainInstr => ({ op: "i64.const", value });
const when = (then: NeutralInstr[], otherwise?: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "empty" },
  then,
  ...(otherwise ? { else: otherwise } : {}),
});

/** `(i64, i64) -> i64`: the high 64 bits of the unsigned product. */
export function buildMultiplyHighDefinition(): SourceObjectDefinition {
  const [a, b, middle] = [0, 1, 2];
  const low = (index: number): NeutralInstr[] => [get(index), wide(0xffff_ffffn), { op: "i64.and" }];
  const high = (index: number): NeutralInstr[] => [get(index), wide(32n), { op: "i64.shr_u" }];
  const times: NeutralInstr = { op: "i64.mul" };
  const plus: NeutralInstr = { op: "i64.add" };
  return {
    locals: [{ name: "middle", type: I64 }],
    body: [
      // middle = high(a) · low(b) + high(low(a) · low(b)), which cannot overflow
      ...high(a),
      ...low(b),
      times,
      ...low(a),
      ...low(b),
      times,
      wide(32n),
      { op: "i64.shr_u" },
      plus,
      set(middle),
      ...high(a),
      ...high(b),
      times,
      ...high(middle),
      plus,
      ...low(a),
      ...high(b),
      times,
      ...low(middle),
      plus,
      wide(32n),
      { op: "i64.shr_u" },
      plus,
    ],
  };
}

export interface DecimalFastBindings {
  readonly powersType: number;
  readonly powersGlobal: number;
  readonly multiplyHigh: number;
}

/** `(mantissa: i64, exponent: i32) -> f64`; the mantissa is at most 10 · {@link DECIMAL_MANTISSA_LIMIT}. */
export function buildDecimalFastDefinition(d: DecimalFastBindings): SourceObjectDefinition {
  const [mantissa, exponent, index, shift, binary, product, rest] = [0, 1, 2, 3, 4, 5, 6];
  const power = (at: NeutralInstr[]): NeutralInstr[] => [
    { op: "global.get", index: d.powersGlobal },
    ...at,
    { op: "sequence.get", type: d.powersType },
  ];
  const unknown: NeutralInstr[] = [{ op: "f64.const", value: NaN }, { op: "return" }];
  /** The double 5^`at`, exact up to {@link EXACT_POWER}. */
  const exactPower = (at: NeutralInstr[]): NeutralInstr[] => [...power(at), { op: "f64.convert_i64_u" }];
  const exactMantissa: NeutralInstr[] = [get(mantissa), { op: "f64.convert_i64_u" }];
  /** product · 2^64 → product, its top bit set again, with `binary` its exponent. */
  const multiplied: NeutralInstr[] = [
    { op: "call", funcIdx: d.multiplyHigh },
    tee(product),
    wide(0n),
    { op: "i64.ge_s" },
    when([
      get(product),
      wide(1n),
      { op: "i64.shl" },
      set(product),
      get(binary),
      word(1),
      { op: "i32.sub" },
      set(binary),
    ]),
  ];
  return {
    locals: [
      { name: "index", type: I32 },
      { name: "shift", type: I32 },
      { name: "binary", type: I32 },
      { name: "product", type: I64 },
      { name: "rest", type: I32 },
    ],
    body: [
      get(mantissa),
      { op: "i64.eqz" },
      when([{ op: "f64.const", value: 0 }, { op: "return" }]),
      // One rounded operation with 5^|exponent|; the factor 2^exponent is exact.
      get(mantissa),
      wide(1n << 53n),
      { op: "i64.le_u" },
      get(exponent),
      word(EXACT_POWER),
      { op: "i32.add" },
      word(2 * EXACT_POWER),
      { op: "i32.le_u" },
      { op: "i32.and" },
      when([
        get(exponent),
        word(0),
        { op: "i32.ge_s" },
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "f64" } },
          then: [...exactMantissa, ...exactPower([get(exponent)]), { op: "f64.mul" }],
          else: [...exactMantissa, ...exactPower([word(0), get(exponent), { op: "i32.sub" }]), { op: "f64.div" }],
        },
        get(exponent),
        word(1023),
        { op: "i32.add" },
        { op: "i64.extend_i32_u" },
        wide(52n),
        { op: "i64.shl" },
        { op: "f64.reinterpret_i64" },
        { op: "f64.mul" },
        { op: "return" },
      ]),
      get(exponent),
      word(-LEAST_EXPONENT),
      { op: "i32.add" },
      word(GREATEST_EXPONENT - LEAST_EXPONENT),
      { op: "i32.gt_u" },
      when(unknown),
      // The mantissa, its top bit set, times the small power's leading bits.
      get(exponent),
      word(-LEAST_POWER),
      { op: "i32.add" },
      set(index),
      get(mantissa),
      get(mantissa),
      { op: "i64.clz" },
      { op: "i64.shl" },
      ...power([get(index), word(SMALL_POWERS), { op: "i32.rem_u" }, tee(shift)]),
      tee(product),
      get(product),
      { op: "i64.clz" },
      { op: "i64.shl" },
      word(64),
      get(shift),
      { op: "i32.add" },
      get(mantissa),
      { op: "i64.clz" },
      get(product),
      { op: "i64.clz" },
      { op: "i64.add" },
      { op: "i32.wrap_i64" },
      { op: "i32.sub" },
      set(binary),
      ...multiplied,
      // Times the large power, 10^p with p = exponent − r: its leading bits stand for 2^(⌊p·log2 10⌋ − 63).
      get(product),
      ...power([get(index), word(SMALL_POWERS), { op: "i32.div_u" }, word(SMALL_POWERS), { op: "i32.add" }]),
      get(binary),
      get(exponent),
      get(shift),
      { op: "i32.sub" },
      word(217706),
      { op: "i32.mul" },
      word(16),
      { op: "i32.shr_s" },
      { op: "i32.add" },
      word(1),
      { op: "i32.add" },
      set(binary),
      ...multiplied,
      // A subnormal or too large value is the exact conversion's.
      get(binary),
      word(1022 + 63),
      { op: "i32.add" },
      tee(binary),
      word(2045),
      { op: "i32.gt_u" },
      when(unknown),
      get(product),
      { op: "i32.wrap_i64" },
      word(2047),
      { op: "i32.and" },
      tee(rest),
      word(1024),
      { op: "i32.sub" },
      ...uncertainty(mantissa),
      { op: "i32.add" },
      ...uncertainty(mantissa),
      word(1),
      { op: "i32.shl" },
      { op: "i32.le_u" },
      when(unknown),
      get(binary),
      { op: "i64.extend_i32_u" },
      wide(52n),
      { op: "i64.shl" },
      get(product),
      wide(11n),
      { op: "i64.shr_u" },
      { op: "i64.add" },
      get(rest),
      word(1024),
      { op: "i32.gt_u" },
      { op: "i64.extend_i32_u" },
      { op: "i64.add" },
      { op: "f64.reinterpret_i64" },
    ],
  };
}

/** The bound of the product's error. */
const uncertainty = (mantissa: number): NeutralInstr[] => [
  word(PRODUCT_ERROR),
  word(LOST_DIGITS_ERROR),
  get(mantissa),
  wide(DECIMAL_MANTISSA_LIMIT),
  { op: "i64.lt_u" },
  { op: "select" },
];

/** The correctly rounded scale: `fast`, and where it answers NaN, `fromSpan` over the decimal's text. */
export const scaleCorrectlyRounded =
  (functions: { readonly fast: number; readonly fromSpan: number }): DecimalScale =>
  (l) => [
    get(l.mant),
    get(l.exp),
    get(l.expSign),
    { op: "i32.mul" },
    get(l.intDrop),
    { op: "i32.add" },
    get(l.fracCount),
    { op: "i32.sub" },
    { op: "call", funcIdx: functions.fast },
    tee(l.result),
    get(l.result),
    { op: "f64.ne" },
    when([get(l.data), get(l.start), get(l.end), { op: "call", funcIdx: functions.fromSpan }, set(l.result)]),
    get(l.result),
    get(l.sign),
    { op: "f64.mul" },
    set(l.result),
  ];
