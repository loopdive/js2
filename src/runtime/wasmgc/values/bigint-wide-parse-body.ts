// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#6656 slice 4) Exact StringToBigInt past 64 bits: a flat `$NativeString`
 * already known to be a StringIntegerLiteral is re-scanned into base-2^32
 * limbs (sign / `0x` `0o` `0b` prefix / digits, stopping at the trailing
 * whitespace the grammar allows) and answered as the canonical carrier: a
 * value that fits in i64 is a plain `$BigInt`, anything wider a `$BigIntWide`.
 *
 * It does not validate. The caller has already run the i64 scanner
 * (`buildStringToBigIntBody` or the `__bigint_ctor` that splices it), which
 * throws on a malformed string and answers the value's low 64 bits; the narrow
 * result and the -2^63 test reuse those bits instead of recomputing them.
 */
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { boxBigIntInstrs } from "./bigint-primitive-bodies.js";
import { whileLoopInstrs } from "./emit-idioms.js";
import { type NativeStringLayout, nativeStringBoundsInstrs } from "./string-layouts.js";
import { C_LC_B, C_LC_O, C_LC_X, C_MINUS, C_PLUS, C_ZERO, emitDigitValue } from "./string-number-grammar.js";
import { skipLeadingWhitespace } from "./string-whitespace.js";

/** Local slots the scan owns, relative to the caller-supplied base index. */
const O_DATA = 0;
const O_I = 1;
const O_END = 2;
const O_C = 3;
const O_RADIX = 4;
const O_DIG = 5;
const O_LIMBS = 6;
const O_USED = 7;
const O_K = 8;
const O_CARRY = 9;
const O_T = 10;
const O_NEG = 11;
const O_OUT = 12;

interface Scan {
  readonly layout: NativeStringLayout;
  readonly carriers: BigIntCarrierTypes;
  /** Absolute local indices: the caller's low-64-bits local and the scan's own slots. */
  readonly at: {
    readonly LO: number;
    readonly DATA: number;
    readonly I: number;
    readonly END: number;
    readonly C: number;
    readonly RADIX: number;
    readonly DIG: number;
    readonly LIMBS: number;
    readonly USED: number;
    readonly K: number;
    readonly CARRY: number;
    readonly T: number;
    readonly NEG: number;
    readonly OUT: number;
  };
}

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const i32c = (value: number): Instr => ({ op: "i32.const", value });
const inc = (index: number, by: number): Instr[] => [get(index), i32c(by), { op: "i32.add" }, set(index)];
const charAt = (s: Scan, offset: number): Instr[] => [
  get(s.at.DATA),
  get(s.at.I),
  ...(offset === 0 ? [] : [i32c(offset), { op: "i32.add" } as Instr]),
  { op: "array.get_u", typeIdx: s.layout.nativeStrDataTypeIdx },
];

/** Skip leading whitespace, then read a decimal sign or a radix prefix. */
function scanPrefix(s: Scan): Instr[] {
  const { DATA, I, END, C, RADIX, NEG } = s.at;
  /** `if ((data[i+1] | 0x20) === letter) { radix = r; i += 2 } else …` */
  const prefixArm = (letter: number, radix: number, elseArm: Instr[]): Instr[] => [
    ...charAt(s, 1),
    i32c(0x20),
    { op: "i32.or" },
    i32c(letter),
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: [i32c(radix), set(RADIX), ...inc(I, 2)], else: elseArm },
  ];
  return [
    ...skipLeadingWhitespace(s.layout.nativeStrDataTypeIdx, DATA, I, END, C),
    i32c(10),
    set(RADIX),
    get(I),
    get(END),
    { op: "i32.lt_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...charAt(s, 0),
        set(C),
        get(C),
        i32c(C_MINUS),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [i32c(1), set(NEG), ...inc(I, 1)],
          else: [
            get(C),
            i32c(C_PLUS),
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: inc(I, 1),
              else: [
                get(C),
                i32c(C_ZERO),
                { op: "i32.eq" },
                get(I),
                i32c(1),
                { op: "i32.add" },
                get(END),
                { op: "i32.lt_s" },
                { op: "i32.and" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: prefixArm(C_LC_X, 16, prefixArm(C_LC_O, 8, prefixArm(C_LC_B, 2, []))),
                },
              ],
            },
          ],
        },
      ],
    },
  ];
}

/** `mag = mag * radix + digit`, limb by limb, until the first non-digit. */
function accumulateDigits(s: Scan): Instr[] {
  const { I, END, C, RADIX, DIG, LIMBS, USED, K, CARRY, T } = s.at;
  const limbs = s.carriers.limbs;
  return [
    // Room for |v|: at most 4 bits per digit, plus slack.
    get(END),
    get(I),
    { op: "i32.sub" },
    i32c(3),
    { op: "i32.shr_u" },
    i32c(2),
    { op: "i32.add" },
    { op: "array.new_default", typeIdx: limbs },
    set(LIMBS),
    ...whileLoopInstrs([
      get(I),
      get(END),
      { op: "i32.ge_s" },
      { op: "br_if", depth: 1 },
      ...charAt(s, 0),
      set(C),
      ...emitDigitValue(C, DIG),
      get(DIG),
      i32c(0),
      { op: "i32.lt_s" },
      get(DIG),
      get(RADIX),
      { op: "i32.ge_s" },
      { op: "i32.or" },
      { op: "br_if", depth: 1 },
      get(DIG),
      { op: "i64.extend_i32_u" },
      set(CARRY),
      i32c(0),
      set(K),
      ...whileLoopInstrs([
        get(K),
        get(USED),
        { op: "i32.ge_u" },
        { op: "br_if", depth: 1 },
        get(LIMBS),
        get(K),
        { op: "array.get", typeIdx: limbs },
        { op: "i64.extend_i32_u" },
        get(RADIX),
        { op: "i64.extend_i32_u" },
        { op: "i64.mul" },
        get(CARRY),
        { op: "i64.add" },
        set(T),
        get(LIMBS),
        get(K),
        get(T),
        { op: "i32.wrap_i64" },
        { op: "array.set", typeIdx: limbs },
        get(T),
        { op: "i64.const", value: 32n },
        { op: "i64.shr_u" },
        set(CARRY),
        ...inc(K, 1),
      ]),
      // radix <= 16, so the carry out of the top limb fits in one new limb.
      get(CARRY),
      { op: "i64.eqz" },
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          get(LIMBS),
          get(USED),
          get(CARRY),
          { op: "i32.wrap_i64" },
          { op: "array.set", typeIdx: limbs },
          ...inc(USED, 1),
        ],
      },
      ...inc(I, 1),
    ]),
  ];
}

/** The canonical carrier for sign `neg`, magnitude `limbs[0..used)`, low bits `lo`. */
function buildResult(s: Scan): Instr[] {
  const { LO, LIMBS, USED, NEG, OUT } = s.at;
  const limbs = s.carriers.limbs;
  return [
    // Fits in i64: fewer than two limbs, a high limb below 2^31, or exactly
    // -2^63 (negative, and its low 64 bits are i64 MIN).
    get(USED),
    i32c(2),
    { op: "i32.lt_u" },
    { op: "if", blockType: { kind: "empty" }, then: [...boxBigIntInstrs(s.carriers.narrow, LO), { op: "return" }] },
    get(USED),
    i32c(2),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        get(LIMBS),
        i32c(1),
        { op: "array.get", typeIdx: limbs },
        i32c(0),
        { op: "i32.ge_s" },
        get(NEG),
        get(LO),
        { op: "i64.const", value: -(1n << 63n) },
        { op: "i64.eq" },
        { op: "i32.and" },
        { op: "i32.or" },
        { op: "if", blockType: { kind: "empty" }, then: [...boxBigIntInstrs(s.carriers.narrow, LO), { op: "return" }] },
      ],
    },
    // Wide: the exact magnitude, trimmed to `used` limbs.
    get(USED),
    { op: "array.new_default", typeIdx: limbs },
    set(OUT),
    get(OUT),
    i32c(0),
    get(LIMBS),
    i32c(0),
    get(USED),
    { op: "array.copy", dstTypeIdx: limbs, srcTypeIdx: limbs },
    get(LO),
    i32c(1),
    get(NEG),
    i32c(1),
    { op: "i32.shl" },
    { op: "i32.sub" },
    get(OUT),
    { op: "ref.as_non_null" },
    { op: "struct.new", typeIdx: s.carriers.wide },
    { op: "extern.convert_any" },
  ];
}

/** The locals `buildExactBigIntFromStringBody` assumes, in order, starting at `base`. */
export function buildExactBigIntFromStringLocals(layout: NativeStringLayout, carriers: BigIntCarrierTypes): LocalDef[] {
  const i32: ValType = { kind: "i32" };
  const i64: ValType = { kind: "i64" };
  return [
    { name: "data", type: { kind: "ref_null", typeIdx: layout.nativeStrDataTypeIdx } },
    { name: "i", type: i32 },
    { name: "end", type: i32 },
    { name: "c", type: i32 },
    { name: "radix", type: i32 },
    { name: "dig", type: i32 },
    { name: "limbs", type: { kind: "ref_null", typeIdx: carriers.limbs } },
    { name: "used", type: i32 },
    { name: "k", type: i32 },
    { name: "carry", type: i64 },
    { name: "t", type: i64 },
    { name: "neg", type: i32 },
    { name: "out", type: { kind: "ref_null", typeIdx: carriers.limbs } },
  ];
}

/**
 * The tail of an `externref`-returning function: scan the flat `$NativeString`
 * in `flatLocal` (a valid StringIntegerLiteral) whose i64 value, wrapped to 64
 * bits, is in `low64Local`. It returns the canonical carrier as `externref`
 * (`return` when narrow; the wide carrier is left on the stack at the end).
 * The slots from `base` must still hold their zero defaults.
 */
export function buildExactBigIntFromStringBody(
  layout: NativeStringLayout,
  carriers: BigIntCarrierTypes,
  flatLocal: number,
  low64Local: number,
  base: number,
): Instr[] {
  const s: Scan = {
    layout,
    carriers,
    at: {
      LO: low64Local,
      DATA: base + O_DATA,
      I: base + O_I,
      END: base + O_END,
      C: base + O_C,
      RADIX: base + O_RADIX,
      DIG: base + O_DIG,
      LIMBS: base + O_LIMBS,
      USED: base + O_USED,
      K: base + O_K,
      CARRY: base + O_CARRY,
      T: base + O_T,
      NEG: base + O_NEG,
      OUT: base + O_OUT,
    },
  };
  return [
    ...nativeStringBoundsInstrs(layout, flatLocal, s.at.DATA, s.at.I, s.at.END),
    ...scanPrefix(s),
    ...accumulateDigits(s),
    ...buildResult(s),
  ];
}
