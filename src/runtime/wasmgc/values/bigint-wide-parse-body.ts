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
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { boxBigIntInstrs } from "./bigint-primitive-bodies.js";
import { counterLoopInstrs, localSlotTable, whileLoopInstrs } from "./emit-idioms.js";
import { type NativeStringLayout, nativeStringBoundsInstrs } from "./string-layouts.js";
import { C_LC_B, C_LC_O, C_LC_X, C_MINUS, C_PLUS, C_ZERO, emitDigitValue } from "./string-number-grammar.js";
import { skipLeadingWhitespace } from "./string-whitespace.js";

/** The scan's own locals, in slot order from the caller's `base`. */
function scanSlots(layout: NativeStringLayout, carriers: BigIntCarrierTypes, base: number) {
  const i32: ValType = { kind: "i32" };
  const i64: ValType = { kind: "i64" };
  return localSlotTable(base, {
    DATA: { name: "data", type: { kind: "ref_null", typeIdx: layout.nativeStrDataTypeIdx } },
    I: { name: "i", type: i32 },
    END: { name: "end", type: i32 },
    C: { name: "c", type: i32 },
    RADIX: { name: "radix", type: i32 },
    DIG: { name: "dig", type: i32 },
    LIMBS: { name: "limbs", type: { kind: "ref_null", typeIdx: carriers.limbs } },
    USED: { name: "used", type: i32 },
    K: { name: "k", type: i32 },
    CARRY: { name: "carry", type: i64 },
    T: { name: "t", type: i64 },
    NEG: { name: "neg", type: i32 },
    OUT: { name: "out", type: { kind: "ref_null", typeIdx: carriers.limbs } },
  });
}

interface Scan {
  readonly layout: NativeStringLayout;
  readonly carriers: BigIntCarrierTypes;
  /** Absolute local indices: the caller's low-64-bits local and the scan's own slots. */
  readonly at: ReturnType<typeof scanSlots>["at"] & { readonly LO: number };
}

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const i32c = (value: number): PlainInstr => ({ op: "i32.const", value });
const inc = (index: number, by: number): NeutralInstr[] => [get(index), i32c(by), { op: "i32.add" }, set(index)];
const charAt = (s: Scan, offset: number): NeutralInstr[] => [
  get(s.at.DATA),
  get(s.at.I),
  ...(offset === 0 ? [] : [i32c(offset), { op: "i32.add" } as NeutralInstr]),
  { op: "sequence.get_unsigned", type: s.layout.nativeStrDataTypeIdx },
];

/** Skip leading whitespace, then read a decimal sign or a radix prefix. */
function scanPrefix(s: Scan): NeutralInstr[] {
  const { DATA, I, END, C, RADIX, NEG } = s.at;
  /** `if ((data[i+1] | 0x20) === letter) { radix = r; i += 2 } else …` */
  const prefixArm = (letter: number, radix: number, elseArm: NeutralInstr[]): NeutralInstr[] => [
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
function accumulateDigits(s: Scan): NeutralInstr[] {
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
    { op: "sequence.new_default", type: limbs },
    set(LIMBS),
    ...counterLoopInstrs({
      i: I,
      bound: [get(END)],
      body: [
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
          { op: "sequence.get", type: limbs },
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
          { op: "sequence.set", type: limbs },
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
            { op: "sequence.set", type: limbs },
            ...inc(USED, 1),
          ],
        },
      ],
    }),
  ];
}

/** The canonical carrier for sign `neg`, magnitude `limbs[0..used)`, low bits `lo`. */
function buildResult(s: Scan): NeutralInstr[] {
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
        { op: "sequence.get", type: limbs },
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
    { op: "sequence.new_default", type: limbs },
    set(OUT),
    get(OUT),
    i32c(0),
    get(LIMBS),
    i32c(0),
    get(USED),
    { op: "sequence.copy", to: limbs, from: limbs },
    get(LO),
    i32c(1),
    get(NEG),
    i32c(1),
    { op: "i32.shl" },
    { op: "i32.sub" },
    get(OUT),
    { op: "object.non_null" },
    { op: "record.new", type: s.carriers.wide },
    { op: "value.from_object" },
  ];
}

/** The locals `buildExactBigIntFromStringBody` assumes, in order, starting at `base`. */
export function buildExactBigIntFromStringLocals(layout: NativeStringLayout, carriers: BigIntCarrierTypes): LocalDef[] {
  return scanSlots(layout, carriers, 0).locals;
}

/**
 * Scan the flat `$NativeString` in `flatLocal` (a valid StringIntegerLiteral)
 * whose i64 value, wrapped to 64 bits, is in `low64Local`, and answer the
 * canonical carrier as `externref`: it `return`s when narrow and leaves the
 * wide carrier on the stack at the end. So it must be the whole remaining body
 * of a dedicated function whose result is `externref`. The slots from `base`
 * must still hold their zero defaults.
 */
export function buildExactBigIntFromStringBody(
  layout: NativeStringLayout,
  carriers: BigIntCarrierTypes,
  flatLocal: number,
  low64Local: number,
  base: number,
): NeutralInstr[] {
  const s: Scan = { layout, carriers, at: { ...scanSlots(layout, carriers, base).at, LO: low64Local } };
  return [
    ...nativeStringBoundsInstrs(layout.nativeStrTypeIdx, flatLocal, s.at.DATA, s.at.I, s.at.END),
    ...scanPrefix(s),
    ...accumulateDigits(s),
    ...buildResult(s),
  ];
}
