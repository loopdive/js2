// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Exact BigInt ToString in radix 2..36 (§6.1.6.2.23) for the two carriers:
 * `(value, radix: i32) -> externref`, a `$NativeString` written right to left
 * into a fresh buffer and returned as a view of it, without a copy.
 */
import type { LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { WIDE_FIELD_MAG, WIDE_FIELD_SIGN } from "./bigint-carrier-layouts.js";
import { localSlotTable, whileLoopInstrs } from "./emit-idioms.js";
import type { NativeStringLayout } from "./string-layouts.js";

const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };

const P_VALUE = 0;
const P_RADIX = 1;

/** The i64 formatter's locals, after its two parameters. */
function narrowSlots(layout: NativeStringLayout) {
  return localSlotTable(P_RADIX + 1, {
    BUF: { name: "buffer", type: { kind: "ref", typeIdx: layout.nativeStrDataTypeIdx } },
    CURSOR: { name: "cursor", type: I32 },
    MAGNITUDE: { name: "magnitude", type: I64 },
    DIGIT: { name: "digit", type: I32 },
  });
}

/** The wide formatter's locals, after its two parameters. */
function wideSlots(layout: NativeStringLayout, carriers: BigIntCarrierTypes) {
  return localSlotTable(P_RADIX + 1, {
    WIDE: { name: "wide", type: { kind: "ref_null", typeIdx: carriers.wide } },
    WORK: { name: "work", type: { kind: "ref_null", typeIdx: carriers.limbs } },
    N: { name: "n", type: I32 },
    BUF: { name: "buf", type: { kind: "ref_null", typeIdx: layout.nativeStrDataTypeIdx } },
    CURSOR: { name: "cursor", type: I32 },
    I: { name: "i", type: I32 },
    REM: { name: "rem", type: I64 },
    CUR: { name: "cur", type: I64 },
    DIGIT: { name: "digit", type: I32 },
    CAP: { name: "cap", type: I32 },
  });
}
type WideAt = ReturnType<typeof wideSlots>["at"];

/** The i64 buffer: sign + 64 binary digits + spare. */
const BUFFER_CAPACITY = 66;

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const i32c = (value: number): PlainInstr => ({ op: "i32.const", value });

/** `buf[cursor] = code; cursor -= 1`. */
function writeAtCursor(data: TypeHandle, buf: number, cursor: number, code: NeutralInstr[]): NeutralInstr[] {
  return [
    get(buf),
    get(cursor),
    ...code,
    { op: "sequence.set", type: data },
    get(cursor),
    i32c(1),
    { op: "i32.sub" },
    set(cursor),
  ];
}

/** The char code of the radix digit (0..35) in local `digit`. */
function digitChar(digit: number): NeutralInstr[] {
  return [
    get(digit),
    i32c(10),
    { op: "i32.lt_u" },
    {
      op: "if",
      blockType: { kind: "val", type: I32 },
      then: [get(digit), i32c(48), { op: "i32.add" }],
      else: [get(digit), i32c(87), { op: "i32.add" }],
    },
  ];
}

/** `NativeString(len, off, data)` over `buf[cursor + 1 ..= last]`, as `externref`; `last` pushes that index. */
function stringFromCursor(
  layout: NativeStringLayout,
  buf: number,
  cursor: number,
  last: NeutralInstr[],
): NeutralInstr[] {
  return [
    ...last,
    get(cursor),
    { op: "i32.sub" },
    get(cursor),
    i32c(1),
    { op: "i32.add" },
    get(buf),
    { op: "record.new", type: layout.nativeStrTypeIdx },
    { op: "value.from_object" },
  ];
}

/** `bigint_toString_radix(i64, i32) -> externref`: the signed i64 `value` in `radix`. */
export function buildI64ToStringRadixDefinition(layout: NativeStringLayout): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  const { at, locals } = narrowSlots(layout);
  const { BUF, CURSOR, MAGNITUDE, DIGIT } = at;
  const data = layout.nativeStrDataTypeIdx;
  const write = (code: NeutralInstr[]): NeutralInstr[] => writeAtCursor(data, BUF, CURSOR, code);
  const body: NeutralInstr[] = [
    i32c(BUFFER_CAPACITY),
    { op: "sequence.new_default", type: data },
    set(BUF),
    i32c(BUFFER_CAPACITY - 1),
    set(CURSOR),
    // Unsigned magnitude makes -2^63 representable without overflow.
    get(P_VALUE),
    { op: "i64.const", value: 0n },
    { op: "i64.lt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: I64 },
      then: [{ op: "i64.const", value: 0n }, get(P_VALUE), { op: "i64.sub" }],
      else: [get(P_VALUE)],
    },
    set(MAGNITUDE),
    get(MAGNITUDE),
    { op: "i64.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: write([i32c(48)]),
      else: whileLoopInstrs([
        get(MAGNITUDE),
        { op: "i64.eqz" },
        { op: "br_if", depth: 1 },
        get(MAGNITUDE),
        get(P_RADIX),
        { op: "i64.extend_i32_u" },
        { op: "i64.rem_u" },
        { op: "i32.wrap_i64" },
        set(DIGIT),
        ...write(digitChar(DIGIT)),
        get(MAGNITUDE),
        get(P_RADIX),
        { op: "i64.extend_i32_u" },
        { op: "i64.div_u" },
        set(MAGNITUDE),
      ]),
    },
    get(P_VALUE),
    { op: "i64.const", value: 0n },
    { op: "i64.lt_s" },
    { op: "if", blockType: { kind: "empty" }, then: write([i32c(45)]), else: [] },
    ...stringFromCursor(layout, BUF, CURSOR, [i32c(BUFFER_CAPACITY - 1)]),
    { op: "return" },
  ];
  return { locals, body };
}

/** `n -= 1` while the top limb `work[n - 1]` is zero. */
function trimLeadingZeroLimbs(carriers: BigIntCarrierTypes, at: WideAt): NeutralInstr[] {
  const { WORK, N } = at;
  return whileLoopInstrs([
    get(N),
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    get(WORK),
    get(N),
    i32c(1),
    { op: "i32.sub" },
    { op: "sequence.get", type: carriers.limbs },
    { op: "br_if", depth: 1 },
    get(N),
    i32c(1),
    { op: "i32.sub" },
    set(N),
  ]);
}

/** One short division of `work[0..n)` by the radix, most significant limb first; the remainder is the next digit. */
function divideStep(layout: NativeStringLayout, carriers: BigIntCarrierTypes, at: WideAt): NeutralInstr[] {
  const { WORK, N, BUF, CURSOR, I, REM, CUR, DIGIT } = at;
  return [
    { op: "i64.const", value: 0n },
    set(REM),
    get(N),
    set(I),
    ...whileLoopInstrs([
      get(I),
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      get(I),
      i32c(1),
      { op: "i32.sub" },
      set(I),
      get(REM),
      { op: "i64.const", value: 32n },
      { op: "i64.shl" },
      get(WORK),
      get(I),
      { op: "sequence.get", type: carriers.limbs },
      { op: "i64.extend_i32_u" },
      { op: "i64.or" },
      set(CUR),
      get(WORK),
      get(I),
      get(CUR),
      get(P_RADIX),
      { op: "i64.extend_i32_u" },
      { op: "i64.div_u" },
      { op: "i32.wrap_i64" },
      { op: "sequence.set", type: carriers.limbs },
      get(CUR),
      get(P_RADIX),
      { op: "i64.extend_i32_u" },
      { op: "i64.rem_u" },
      set(REM),
    ]),
    get(REM),
    { op: "i32.wrap_i64" },
    set(DIGIT),
    ...writeAtCursor(layout.nativeStrDataTypeIdx, BUF, CURSOR, digitChar(DIGIT)),
  ];
}

/**
 * `bigint_wide_toString_radix(anyref, i32) -> externref`: the `$BigIntWide` `value` in `radix`, by repeated short
 * division of a copy of the magnitude. `value` must already be known to be a `$BigIntWide`.
 */
export function buildWideBigIntToStringRadixDefinition(
  layout: NativeStringLayout,
  carriers: BigIntCarrierTypes,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { at, locals } = wideSlots(layout, carriers);
  const { WIDE, WORK, N, BUF, CURSOR, CAP } = at;
  const data = layout.nativeStrDataTypeIdx;
  const capMinusOne = (): NeutralInstr[] => [get(CAP), i32c(1), { op: "i32.sub" }];
  const body: NeutralInstr[] = [
    get(P_VALUE),
    { op: "object.as", type: carriers.wide },
    { op: "local.tee", index: WIDE },
    { op: "record.get", type: carriers.wide, field: WIDE_FIELD_MAG },
    { op: "sequence.length" },
    { op: "local.tee", index: N },
    { op: "sequence.new_default", type: carriers.limbs },
    set(WORK),
    get(WORK),
    i32c(0),
    get(WIDE),
    { op: "record.get", type: carriers.wide, field: WIDE_FIELD_MAG },
    i32c(0),
    get(N),
    { op: "sequence.copy", to: carriers.limbs, from: carriers.limbs },
    // radix 2 needs 32 digits per limb, plus the sign and one spare.
    get(N),
    i32c(32),
    { op: "i32.mul" },
    i32c(2),
    { op: "i32.add" },
    { op: "local.tee", index: CAP },
    { op: "sequence.new_default", type: data },
    set(BUF),
    ...capMinusOne(),
    set(CURSOR),
    ...whileLoopInstrs([
      ...trimLeadingZeroLimbs(carriers, at),
      get(N),
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      ...divideStep(layout, carriers, at),
    ]),
    get(WIDE),
    { op: "record.get", type: carriers.wide, field: WIDE_FIELD_SIGN },
    i32c(0),
    { op: "i32.lt_s" },
    { op: "if", blockType: { kind: "empty" }, then: writeAtCursor(data, BUF, CURSOR, [i32c(45)]) },
    ...stringFromCursor(layout, BUF, CURSOR, capMinusOne()),
  ];
  return { locals, body };
}
