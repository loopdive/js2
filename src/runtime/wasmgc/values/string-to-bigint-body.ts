// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#6642, S61) Native StringToBigInt — ECMA-262 §7.1.14 / StringIntegerLiteral.
 *
 * WHY THIS EXISTS. Under `--target standalone` there is no JS host to satisfy a
 * `BigInt(string)` import, and `__bigint_ctor`'s native body (registry/imports.ts)
 * ended in `throw SyntaxError "Cannot convert string to a BigInt in standalone
 * mode"` for every non-number, non-boolean, non-bigint operand. That terminal is
 * what stops `@js-temporal/polyfill` from ever handing a real BigInt back: its
 * JSBI→BigInt converter is
 *
 *     void 0 !== globalThis.BigInt ? globalThis.BigInt(t.toString(10)) : t
 *
 * i.e. it always passes a decimal STRING. (The `globalThis.BigInt` half of that
 * gap is fixed separately — see #6642's S61 section.)
 *
 * WHY NOT `__str_to_number` + `i64.trunc_sat_f64_s`. Precision is the entire
 * point. A nanosecond epoch (`217175010123456789`) has 18 significant decimal
 * digits; an f64 carries ~15.95. Routing through the double parser answers
 * `217175010123456792` — the bug this is meant to fix, re-introduced one layer
 * down. This scanner accumulates straight into i64.
 *
 * GRAMMAR (§7.1.14 StringToBigInt → StringIntegerLiteral):
 *
 *     StringIntegerLiteral ::: StrWhiteSpace?
 *                            | StrWhiteSpace? StrIntegerLiteral StrWhiteSpace?
 *     StrIntegerLiteral    ::: SignedInteger | NonDecimalIntegerLiteral
 *     SignedInteger        ::: DecimalDigits | + DecimalDigits | - DecimalDigits
 *     NonDecimalIntegerLiteral ::: 0x… | 0o… | 0b…  (NO leading sign)
 *
 * so: empty / all-whitespace → `0n`; a leading sign is decimal-only (`-0x10` is
 * a SyntaxError, exactly as `Number("-0x10")` is NaN, #3570's rule for the
 * sibling scanner); the WHOLE trimmed string must be consumed (`"12abc"` is a
 * SyntaxError, not `12n` — this is not `parseInt`'s longest-prefix rule); and a
 * radix prefix with no digits after it (`"0x"`) is a SyntaxError.
 *
 * RANGE. The standalone BigInt carrier is a single immutable i64
 * (`$BigInt`, registry/imports.ts), so this scanner is exact for
 * [-2^63, 2^63-1] and WRAPS modulo 2^64 above it — `i64.mul`/`i64.add` are
 * wrapping ops and neither traps. That is deliberately the SAME answer the rest
 * of the standalone BigInt lane already gives for arithmetic overflow
 * (`(2n**62n)*4n` wraps there too), so a literal and a parsed string agree; it
 * is not spec-arbitrary-precision, and making the parser trap or throw where
 * `*`/`+` silently wrap would be the surprising choice. Arbitrary precision is
 * a whole-lane change (a limb representation), not a parser change.
 *
 * Shape follows `string-number-bodies.ts`: a body-builder over caller-owned
 * locals, so the scan can be spliced INLINE into `__bigint_ctor` rather than
 * minted as its own function — inlining adds no entry to the function index
 * space, so no already-emitted `call` immediate shifts (the #6642/S59 Fix 1
 * hazard) and no module that does not reach `__bigint_ctor` moves a byte.
 */
import type { FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { trimStringBounds } from "./string-whitespace.js";
import { type NativeStringLayout, nativeStringBoundsInstrs } from "./string-layouts.js";
import { counterLoopInstrs, localSlotTable } from "./emit-idioms.js";
import {
  C_MINUS,
  C_PLUS,
  C_ZERO,
  C_UC_B,
  C_UC_O,
  C_UC_X,
  C_LC_B,
  C_LC_O,
  C_LC_X,
  emitDigitValue,
} from "./string-number-grammar.js";

/** The scanner's locals, in slot order from the caller-supplied `base`; `FLAT` comes first. */
function stringToBigIntSlots(layout: NativeStringLayout, base: number) {
  const i32: ValType = { kind: "i32" };
  return localSlotTable(base, {
    FLAT: { name: "b2i_flat", type: { kind: "ref", typeIdx: layout.nativeStrTypeIdx } },
    DATA: { name: "b2i_data", type: { kind: "ref", typeIdx: layout.nativeStrDataTypeIdx } },
    END: { name: "b2i_end", type: i32 },
    I: { name: "b2i_i", type: i32 },
    C: { name: "b2i_c", type: i32 },
    NEG: { name: "b2i_neg", type: i32 },
    ACC: { name: "b2i_acc", type: { kind: "i64" } },
    RADIX: { name: "b2i_radix", type: i32 },
    DIG: { name: "b2i_dig", type: i32 },
    OK: { name: "b2i_ok", type: i32 },
    SAWDIGIT: { name: "b2i_sawDigit", type: i32 },
    SAWSIGN: { name: "b2i_sawSign", type: i32 },
  });
}

/** The locals `buildStringToBigIntBody` assumes, in order, starting at `base`. */
export function buildStringToBigIntLocals(layout: NativeStringLayout): LocalDef[] {
  return stringToBigIntSlots(layout, 0).locals;
}

/**
 * Scan the `$AnyString` in `anyLocal` (an `anyref`-typed local already holding
 * `any.convert_extern` of the operand) as a StringIntegerLiteral.
 *
 * Leaves ONE `i64` on the stack: the value wrapped to 64 bits. On a grammar
 * violation it splices `onInvalid` (the caller's SyntaxError throw) instead —
 * the caller owns the error machinery so this leaf module keeps no dependency
 * on the import registry.
 *
 * The flattened `$NativeString` stays in local `base`, the first slot, so an
 * exact scan (`buildExactBigIntFromStringBody`) can follow without flattening
 * again.
 *
 * @param base index of the first of `buildStringToBigIntLocals`' slots.
 */
export function buildStringToBigIntBody(
  layout: NativeStringLayout,
  flattenHandle: FuncHandle,
  anyLocal: number,
  base: number,
  onInvalid: NeutralInstr[],
): NeutralInstr[] {
  const dataTypeIdx = layout.nativeStrDataTypeIdx;
  const { FLAT, DATA, END, I, C, NEG, ACC, RADIX, DIG, OK, SAWDIGIT, SAWSIGN } = stringToBigIntSlots(layout, base).at;
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const set = (index: number): PlainInstr => ({ op: "local.set", index });
  const i32c = (value: number): PlainInstr => ({ op: "i32.const", value });

  /** `c = data[i]` */
  const getC: NeutralInstr[] = [get(DATA), get(I), { op: "sequence.get_unsigned", type: dataTypeIdx }, set(C)];
  /** `data[i + k]` on the stack. */
  const charAt = (k: number): NeutralInstr[] => [
    get(DATA),
    get(I),
    i32c(k),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: dataTypeIdx },
  ];
  /** `i += k` */
  const advance = (k: number): NeutralInstr[] => [get(I), i32c(k), { op: "i32.add" }, set(I)];

  /** One `0<p>` radix-prefix arm; `elseArm` chains the next letter pair. */
  const radixArm = (upper: number, lower: number, radix: number, elseArm: NeutralInstr[]): NeutralInstr[] => [
    ...charAt(1),
    i32c(upper),
    { op: "i32.eq" },
    ...charAt(1),
    i32c(lower),
    { op: "i32.eq" },
    { op: "i32.or" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [i32c(radix), set(RADIX), ...advance(2)],
      else: elseArm,
    },
  ];

  // flatten; data/i/end over the logical string (a flat string may carry a
  // nonzero `off`, exactly as the StringToNumber prelude handles).
  const body: NeutralInstr[] = [
    { op: "local.get", index: anyLocal },
    { op: "object.as", type: layout.anyStrTypeIdx },
    { op: "call", funcIdx: flattenHandle },
    set(FLAT),
    ...nativeStringBoundsInstrs(layout.nativeStrTypeIdx, FLAT, DATA, I, END),

    ...trimStringBounds(dataTypeIdx, DATA, I, END, C),

    // acc = 0; neg = 0; sawSign = 0; sawDigit = 0; radix = 10; ok = 1
    // `ok` starts TRUE so the empty / all-whitespace string falls straight
    // out as `0n` (§7.1.14 step 2) without a dedicated arm.
    { op: "i64.const", value: 0n },
    set(ACC),
    i32c(0),
    set(NEG),
    i32c(0),
    set(SAWSIGN),
    i32c(0),
    set(SAWDIGIT),
    i32c(10),
    set(RADIX),
    i32c(1),
    set(OK),

    get(I),
    get(END),
    { op: "i32.lt_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        // --- optional sign (decimal only) ---
        ...getC,
        get(C),
        i32c(C_MINUS),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [i32c(1), set(NEG), i32c(1), set(SAWSIGN), ...advance(1)],
          else: [
            get(C),
            i32c(C_PLUS),
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [i32c(1), set(SAWSIGN), ...advance(1)],
            },
          ],
        },

        // --- NonDecimalIntegerLiteral prefix: no sign, "0" + x/o/b, >=2 left ---
        get(SAWSIGN),
        { op: "i32.eqz" },
        get(I),
        i32c(1),
        { op: "i32.add" },
        get(END),
        { op: "i32.lt_s" },
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            get(DATA),
            get(I),
            { op: "sequence.get_unsigned", type: dataTypeIdx },
            i32c(C_ZERO),
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: radixArm(C_UC_X, C_LC_X, 16, radixArm(C_UC_O, C_LC_O, 8, radixArm(C_UC_B, C_LC_B, 2, []))),
            },
          ],
        },

        // --- digit loop; every code unit up to `end` must be a digit of
        //     `radix`, and there must be at least one.
        ...counterLoopInstrs({
          i: I,
          bound: [get(END)],
          body: [
            ...getC,
            ...emitDigitValue(C, DIG),
            get(DIG),
            i32c(0),
            { op: "i32.lt_s" },
            get(DIG),
            get(RADIX),
            { op: "i32.ge_s" },
            { op: "i32.or" },
            {
              op: "if",
              blockType: { kind: "empty" },
              // depth 2 = out of the enclosing `loop` AND its `block`.
              then: [i32c(0), set(OK), { op: "br", depth: 2 }],
            },
            get(ACC),
            get(RADIX),
            { op: "i64.extend_i32_s" },
            { op: "i64.mul" },
            get(DIG),
            { op: "i64.extend_i32_s" },
            { op: "i64.add" },
            set(ACC),
            i32c(1),
            set(SAWDIGIT),
          ],
        }),

        // A trimmed-non-empty literal with no digit at all ("+", "0x", "-")
        // is a SyntaxError, not 0n.
        get(SAWDIGIT),
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [i32c(0), set(OK)],
        },

        get(NEG),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [{ op: "i64.const", value: 0n }, get(ACC), { op: "i64.sub" }, set(ACC)],
        },
      ],
    },

    get(OK),
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: onInvalid },
    get(ACC),
  ];
  return body;
}
