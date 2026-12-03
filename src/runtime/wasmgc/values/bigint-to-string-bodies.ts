// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import { WIDE_FIELD_MAG, WIDE_FIELD_SIGN } from "./bigint-carrier-layouts.js";

const BUFFER_CAPACITY = 66; // sign + 64 binary digits + spare

/** `buffer[cursor] = code; cursor -= 1` — digits are written right to left. */
function writeAtCursor(data: TypeHandle, buffer: number, cursor: number, code: Instr[]): Instr[] {
  return [
    { op: "local.get", index: buffer },
    { op: "local.get", index: cursor },
    ...code,
    { op: "array.set", typeIdx: data },
    { op: "local.get", index: cursor },
    { op: "i32.const", value: 1 },
    { op: "i32.sub" },
    { op: "local.set", index: cursor },
  ];
}

/** The char code of the radix digit (0..35) held in local `digit`. */
function digitChar(digit: number): Instr[] {
  return [
    { op: "local.get", index: digit },
    { op: "i32.const", value: 10 },
    { op: "i32.lt_u" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [{ op: "local.get", index: digit }, { op: "i32.const", value: 48 }, { op: "i32.add" }],
      else: [{ op: "local.get", index: digit }, { op: "i32.const", value: 87 }, { op: "i32.add" }],
    },
  ];
}

export interface BigIntStringTypes {
  readonly nativeStr: TypeHandle;
  readonly data: TypeHandle;
}

export interface WideBigIntStringTypes extends BigIntStringTypes {
  readonly wide: TypeHandle;
  readonly limbs: TypeHandle;
}

/** `bigint_toString_radix(i64, i32) -> externref` — exact signed-i64 BigInt formatting for radices 2..36. */
export function buildI64ToStringRadixBody(types: BigIntStringTypes): { locals: LocalDef[]; body: Instr[] } {
  const i32: ValType = { kind: "i32" };
  const i64: ValType = { kind: "i64" };
  const L_VALUE = 0;
  const L_RADIX = 1;
  const L_BUFFER = 2;
  const L_CURSOR = 3;
  const L_MAGNITUDE = 4;
  const L_DIGIT = 5;
  const write = (code: Instr[]): Instr[] => writeAtCursor(types.data, L_BUFFER, L_CURSOR, code);

  const body: Instr[] = [
    { op: "i32.const", value: BUFFER_CAPACITY },
    { op: "array.new_default", typeIdx: types.data },
    { op: "local.set", index: L_BUFFER },
    { op: "i32.const", value: BUFFER_CAPACITY - 1 },
    { op: "local.set", index: L_CURSOR },
    // Unsigned magnitude makes -2^63 representable without overflow.
    { op: "local.get", index: L_VALUE },
    { op: "i64.const", value: 0n },
    { op: "i64.lt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: i64 },
      then: [{ op: "i64.const", value: 0n }, { op: "local.get", index: L_VALUE }, { op: "i64.sub" }],
      else: [{ op: "local.get", index: L_VALUE }],
    },
    { op: "local.set", index: L_MAGNITUDE },
    { op: "local.get", index: L_MAGNITUDE },
    { op: "i64.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: write([{ op: "i32.const", value: 48 }]),
      else: [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            {
              op: "loop",
              blockType: { kind: "empty" },
              body: [
                { op: "local.get", index: L_MAGNITUDE },
                { op: "i64.eqz" },
                { op: "br_if", depth: 1 },
                { op: "local.get", index: L_MAGNITUDE },
                { op: "local.get", index: L_RADIX },
                { op: "i64.extend_i32_u" },
                { op: "i64.rem_u" },
                { op: "i32.wrap_i64" },
                { op: "local.set", index: L_DIGIT },
                ...write(digitChar(L_DIGIT)),
                { op: "local.get", index: L_MAGNITUDE },
                { op: "local.get", index: L_RADIX },
                { op: "i64.extend_i32_u" },
                { op: "i64.div_u" },
                { op: "local.set", index: L_MAGNITUDE },
                { op: "br", depth: 0 },
              ],
            },
          ],
        },
      ],
    },
    { op: "local.get", index: L_VALUE },
    { op: "i64.const", value: 0n },
    { op: "i64.lt_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: write([{ op: "i32.const", value: 45 }]),
      else: [],
    },
    // NativeString(len, offset, backing data); no copy is required.
    { op: "i32.const", value: BUFFER_CAPACITY - 1 },
    { op: "local.get", index: L_CURSOR },
    { op: "i32.sub" },
    { op: "local.get", index: L_CURSOR },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.get", index: L_BUFFER },
    { op: "struct.new", typeIdx: types.nativeStr },
    { op: "extern.convert_any" },
    { op: "return" },
  ];
  return {
    locals: [
      { name: "buffer", type: { kind: "ref", typeIdx: types.data } },
      { name: "cursor", type: i32 },
      { name: "magnitude", type: i64 },
      { name: "digit", type: i32 },
    ],
    body,
  };
}

/**
 * `bigint_wide_toString_radix(anyref, i32) -> externref` — exact ToString of a
 * `$BigIntWide` in radix 2..36, by repeated short division of a copy of the
 * magnitude. The argument must already be known to be a `$BigIntWide`.
 */
export function buildWideBigIntToStringRadixBody(types: WideBigIntStringTypes): {
  locals: LocalDef[];
  body: Instr[];
} {
  const P_VALUE = 0;
  const P_RADIX = 1;
  const WIDE = 2;
  const WORK = 3;
  const N = 4;
  const BUF = 5;
  const CURSOR = 6;
  const I = 7;
  const REM = 8;
  const CUR = 9;
  const DIGIT = 10;
  const CAP = 11;
  const write = (code: Instr[]): Instr[] => writeAtCursor(types.data, BUF, CURSOR, code);
  const trim: Instr = {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          { op: "local.get", index: N },
          { op: "i32.eqz" },
          { op: "br_if", depth: 1 },
          { op: "local.get", index: WORK },
          { op: "local.get", index: N },
          { op: "i32.const", value: 1 },
          { op: "i32.sub" },
          { op: "array.get", typeIdx: types.limbs },
          { op: "br_if", depth: 1 },
          { op: "local.get", index: N },
          { op: "i32.const", value: 1 },
          { op: "i32.sub" },
          { op: "local.set", index: N },
          { op: "br", depth: 0 },
        ],
      },
    ],
  };
  // One short division of WORK[0..N) by the radix; the remainder is a digit.
  const divide: Instr[] = [
    { op: "i64.const", value: 0n },
    { op: "local.set", index: REM },
    { op: "local.get", index: N },
    { op: "local.set", index: I },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: I },
            { op: "i32.eqz" },
            { op: "br_if", depth: 1 },
            { op: "local.get", index: I },
            { op: "i32.const", value: 1 },
            { op: "i32.sub" },
            { op: "local.set", index: I },
            { op: "local.get", index: REM },
            { op: "i64.const", value: 32n },
            { op: "i64.shl" },
            { op: "local.get", index: WORK },
            { op: "local.get", index: I },
            { op: "array.get", typeIdx: types.limbs },
            { op: "i64.extend_i32_u" },
            { op: "i64.or" },
            { op: "local.set", index: CUR },
            { op: "local.get", index: WORK },
            { op: "local.get", index: I },
            { op: "local.get", index: CUR },
            { op: "local.get", index: P_RADIX },
            { op: "i64.extend_i32_u" },
            { op: "i64.div_u" },
            { op: "i32.wrap_i64" },
            { op: "array.set", typeIdx: types.limbs },
            { op: "local.get", index: CUR },
            { op: "local.get", index: P_RADIX },
            { op: "i64.extend_i32_u" },
            { op: "i64.rem_u" },
            { op: "local.set", index: REM },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    { op: "local.get", index: REM },
    { op: "i32.wrap_i64" },
    { op: "local.set", index: DIGIT },
    ...write(digitChar(DIGIT)),
  ];
  const body: Instr[] = [
    { op: "local.get", index: P_VALUE },
    { op: "ref.cast", typeIdx: types.wide },
    { op: "local.tee", index: WIDE },
    { op: "struct.get", typeIdx: types.wide, fieldIdx: WIDE_FIELD_MAG },
    { op: "array.len" },
    { op: "local.tee", index: N },
    { op: "array.new_default", typeIdx: types.limbs },
    { op: "local.set", index: WORK },
    { op: "local.get", index: WORK },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: WIDE },
    { op: "struct.get", typeIdx: types.wide, fieldIdx: WIDE_FIELD_MAG },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: N },
    { op: "array.copy", dstTypeIdx: types.limbs, srcTypeIdx: types.limbs },
    // radix 2 needs 32 digits per limb, plus the sign and one spare.
    { op: "local.get", index: N },
    { op: "i32.const", value: 32 },
    { op: "i32.mul" },
    { op: "i32.const", value: 2 },
    { op: "i32.add" },
    { op: "local.tee", index: CAP },
    { op: "array.new_default", typeIdx: types.data },
    { op: "local.set", index: BUF },
    { op: "local.get", index: CAP },
    { op: "i32.const", value: 1 },
    { op: "i32.sub" },
    { op: "local.set", index: CURSOR },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            trim,
            { op: "local.get", index: N },
            { op: "i32.eqz" },
            { op: "br_if", depth: 1 },
            ...divide,
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    { op: "local.get", index: WIDE },
    { op: "struct.get", typeIdx: types.wide, fieldIdx: WIDE_FIELD_SIGN },
    { op: "i32.const", value: 0 },
    { op: "i32.lt_s" },
    { op: "if", blockType: { kind: "empty" }, then: write([{ op: "i32.const", value: 45 }]) },
    { op: "local.get", index: CAP },
    { op: "i32.const", value: 1 },
    { op: "i32.sub" },
    { op: "local.get", index: CURSOR },
    { op: "i32.sub" },
    { op: "local.get", index: CURSOR },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.get", index: BUF },
    { op: "struct.new", typeIdx: types.nativeStr },
    { op: "extern.convert_any" },
  ];
  return {
    locals: [
      { name: "wide", type: { kind: "ref_null", typeIdx: types.wide } },
      { name: "work", type: { kind: "ref_null", typeIdx: types.limbs } },
      { name: "n", type: { kind: "i32" } },
      { name: "buf", type: { kind: "ref_null", typeIdx: types.data } },
      { name: "cursor", type: { kind: "i32" } },
      { name: "i", type: { kind: "i32" } },
      { name: "rem", type: { kind: "i64" } },
      { name: "cur", type: { kind: "i64" } },
      { name: "digit", type: { kind: "i32" } },
      { name: "cap", type: { kind: "i32" } },
    ],
    body,
  };
}
