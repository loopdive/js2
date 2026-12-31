// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#1537) `(value, negative, buffer, position) -> position`: Number::toString (§6.1.6.1.20) of the finite `value`
 * without its sign, and a `-` where `negative` says so, into `buffer` from `position` on. Answers where the text ends.
 *
 * The k digits of the number are written from the last one to the first, each at its place, so nothing is copied. The
 * decimal point stands before the digit number `point`, or nowhere if that is k.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  blockLoop,
  i32Const as n,
  i32If,
  i32Local,
  i64Const,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  minimum,
} from "./emit-idioms.js";
import { type NativeRyuBody, RYU_I64, type RyuToBufferResources } from "./number-ryu-signatures.js";
import { C_DOT, C_LC_E, C_MINUS, C_PLUS, C_ZERO } from "./string-number-grammar.js";
export type { RyuToBufferResources } from "./number-ryu-signatures.js";

/** The longest text: `-0.00000` and 17 digits. */
export const LONGEST_NUMBER_TEXT = 25;

/**
 * §6.1.6.1.20 steps 6 to 10: a number is written without an exponent where its point stands from five places left of the
 * first digit to 21 right of it.
 */
const LEAST_PLACE = -5;
const LARGEST_PLACE = 21;

export function buildRyuToBufferBody({
  digits: digitsOf,
  stringDataTypeIdx: type,
}: RyuToBufferResources): NativeRyuBody {
  const [value, negative, buffer, position] = [0, 1, 2, 3];
  const { at, locals } = localSlotTable(4, {
    digits: { name: "digits", type: RYU_I64 },
    power: { name: "power", type: RYU_I64 },
    count: i32Local("count"),
    /** Where the point stands, counted from the first digit. */
    place: i32Local("place"),
    point: i32Local("point"),
    start: i32Local("start"),
    end: i32Local("end"),
    isFixed: i32Local("isFixed"),
  });
  const put = (index: readonly NeutralInstr[], ...unit: NeutralInstr[]): NeutralInstr[] => [
    get(buffer),
    ...index,
    ...unit,
    { op: "sequence.set", type },
  ];
  const zeros = (from: number, count: readonly NeutralInstr[]): NeutralInstr[] => [
    get(buffer),
    get(from),
    n(C_ZERO),
    ...count,
    { op: "sequence.fill", type },
  ];
  const minus = (a: number, b: number): NeutralInstr[] => [get(a), get(b), { op: "i32.sub" }];
  /** The last `count` digits of `digits`, the first of them at `start`; uses both up. */
  const writeDigits: NeutralInstr = blockLoop<NeutralInstr>([
    ...increment(at.count, -1),
    ...put(
      [
        get(at.start),
        get(at.count),
        { op: "i32.add" },
        get(at.count),
        get(at.point),
        { op: "i32.ge_s" },
        { op: "i32.add" },
      ],
      get(at.digits),
      i64Const(10n),
      { op: "i64.rem_u" },
      { op: "i32.wrap_i64" },
      n(C_ZERO),
      { op: "i32.add" },
    ),
    get(at.digits),
    i64Const(10n),
    { op: "i64.div_u" },
    set(at.digits),
    get(at.count),
    { op: "br_if", depth: 0 },
  ]);
  const countDigits: NeutralInstr[] = [
    i64Const(1n),
    set(at.power),
    blockLoop<NeutralInstr>([
      ...increment(at.count),
      get(at.power),
      i64Const(10n),
      { op: "i64.mul" },
      tee(at.power),
      get(at.digits),
      { op: "i64.le_u" },
      { op: "br_if", depth: 0 },
    ]),
  ];
  /** `0.` and the zeros before the first digit. */
  const leadingZeros: NeutralInstr[] = [
    ...minus(position, at.place),
    n(2),
    { op: "i32.add" },
    set(at.start),
    ...zeros(position, minus(at.start, position)),
    ...put([get(position), n(1), { op: "i32.add" }], n(C_DOT)),
    get(at.count),
    set(at.point),
  ];
  const hasPoint: NeutralInstr[] = [get(at.point), get(at.count), { op: "i32.lt_s" }];
  const trailingZeros = minus(at.place, at.count);
  const isAtLeast = (limit: number): NeutralInstr[] => [get(at.place), n(limit), { op: "i32.ge_s" }];
  const exponent: NeutralInstr[] = [
    ...put([get(at.end)], n(C_LC_E)),
    ...put([get(at.end), n(1), { op: "i32.add" }], n(C_PLUS), n(C_MINUS), ...isAtLeast(1), { op: "select" }),
    // The exponent is one less than the place, and has up to three digits.
    ...isAtLeast(1),
    ifEmpty<NeutralInstr>(
      [get(at.place), n(1), { op: "i32.sub" }, set(at.place)],
      [n(1), get(at.place), { op: "i32.sub" }, set(at.place)],
    ),
    get(at.place),
    { op: "i64.extend_i32_u" },
    set(at.digits),
    n(1),
    ...isAtLeast(10),
    { op: "i32.add" },
    ...isAtLeast(100),
    { op: "i32.add" },
    tee(at.count),
    tee(at.point),
    get(at.end),
    n(2),
    { op: "i32.add" },
    tee(at.start),
    { op: "i32.add" },
    set(at.end),
    writeDigits,
  ];
  return {
    locals,
    body: [
      get(value),
      { op: "f64.abs" },
      { op: "call", funcIdx: digitsOf },
      set(at.place),
      set(at.digits),
      ...countDigits,
      get(at.place),
      get(at.count),
      { op: "i32.add" },
      set(at.place),
      get(negative),
      ifEmpty<NeutralInstr>([...put([get(position)], n(C_MINUS)), ...increment(position)]),
      get(at.place),
      n(LEAST_PLACE),
      { op: "i32.sub" },
      n(LARGEST_PLACE - LEAST_PLACE + 1),
      { op: "i32.lt_u" },
      set(at.isFixed),
      get(position),
      set(at.start),
      // d.ddd with an exponent; ddd.ddd or ddd without one.
      get(at.isFixed),
      i32If([get(at.place)], [n(1)]),
      set(at.point),
      ...minimum([get(at.point)], [get(at.count)]),
      set(at.point),
      get(at.point),
      n(0),
      { op: "i32.le_s" },
      ifEmpty(leadingZeros),
      ...hasPoint,
      ifEmpty(put([get(at.start), get(at.point), { op: "i32.add" }], n(C_DOT))),
      get(at.start),
      get(at.count),
      { op: "i32.add" },
      ...hasPoint,
      { op: "i32.add" },
      set(at.end),
      // An integer that ends in zeros.
      get(at.isFixed),
      get(at.place),
      get(at.count),
      { op: "i32.gt_s" },
      { op: "i32.and" },
      ifEmpty<NeutralInstr>([
        ...zeros(at.end, trailingZeros),
        get(at.end),
        ...trailingZeros,
        { op: "i32.add" },
        set(at.end),
      ]),
      writeDigits,
      get(at.isFixed),
      { op: "i32.eqz" },
      ifEmpty(exponent),
      get(at.end),
    ],
  };
}
