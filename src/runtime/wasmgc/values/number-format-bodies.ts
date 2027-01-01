// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { f64Const, i32Const, ifEmpty, increment, localGet, localSet } from "./emit-idioms.js";
import { firstUnits, firstUnitsLocals, type NumberFormatStringTypes } from "./number-format-radix-bodies.js";
import { LONGEST_NUMBER_TEXT } from "./number-ryu-to-buffer.js";
import { C_MINUS } from "./string-number-grammar.js";

export interface NativeNumberFormatBody {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
}

/** One reference-parameterized signature owner for recipes and legacy adapters. */
export function numberFormatSignatures<R>(refs: { readonly data: R; readonly nullableData: R; readonly anyString: R }) {
  const f64 = { kind: "f64" } as const;
  const i32 = { kind: "i32" } as const;
  const extern = { kind: "externref" } as const;
  return {
    finalize: { params: [refs.data, i32], results: [extern] },
    new: { params: [f64], results: [refs.nullableData] },
    get: { params: [refs.nullableData, f64], results: [f64] },
    set: { params: [refs.nullableData, f64, f64], results: [] },
    fin: { params: [refs.nullableData, f64], results: [refs.anyString] },
    radixBody: { params: [f64, f64], results: [refs.anyString] },
    radixThunk: { params: [f64, f64], results: [extern] },
    toString: { params: [f64], results: [extern] },
    nativeToString: { params: [f64], results: [refs.anyString] },
    indexText: { params: [i32], results: [refs.anyString] },
    withDigits: { params: [f64, f64], results: [extern] },
  };
}
/** The radix formatter is fast up to here. Ryū answers a larger integer at once (`number-short-decimals.ts`). */
const LARGEST_INT32 = 2 ** 31 - 1;

function putConst(strDataTypeIdx: number, bufLocal: number, posLocal: number, code: number): NeutralInstr[] {
  return [
    localGet(bufLocal),
    localGet(posLocal),
    i32Const(code),
    { op: "sequence.set", type: strDataTypeIdx },
    ...increment(posLocal),
  ];
}

function emitNonFinitePrologue(
  finalizeIdx: number,
  strDataTypeIdx: number,
  valueLocal: number,
  bufLocal: number,
  posLocal: number,
  negLocal: number,
  absLocal: number,
): NeutralInstr[] {
  const writeWord = (word: string): NeutralInstr[] => [
    ...[...word].flatMap((letter) => putConst(strDataTypeIdx, bufLocal, posLocal, letter.charCodeAt(0))),
    localGet(bufLocal),
    localGet(posLocal),
    { op: "call", funcIdx: finalizeIdx },
    { op: "return" },
  ];

  return [
    i32Const(LONGEST_NUMBER_TEXT),
    { op: "sequence.new_default", type: strDataTypeIdx },
    localSet(bufLocal),
    i32Const(0),
    localSet(posLocal),
    localGet(valueLocal),
    localGet(valueLocal),
    { op: "f64.ne" },
    ifEmpty(writeWord("NaN")),
    localGet(valueLocal),
    f64Const(0),
    { op: "f64.lt" },
    localSet(negLocal),
    localGet(valueLocal),
    { op: "f64.abs" },
    localSet(absLocal),
    localGet(absLocal),
    f64Const(Infinity),
    { op: "f64.eq" },
    ifEmpty([
      localGet(negLocal),
      ifEmpty(putConst(strDataTypeIdx, bufLocal, posLocal, C_MINUS)),
      ...writeWord("Infinity"),
    ]),
  ];
}

/** `(buffer, length) -> string`. */
export function buildNumberFormatFinalizeBody(types: NumberFormatStringTypes): NativeNumberFormatBody {
  return {
    locals: firstUnitsLocals(types),
    body: [...firstUnits(types, 0, 1, 2), { op: "value.from_object" }, { op: "return" }],
  };
}

/**
 * Whether `number_toString` answers a safe integer before it allocates its scratch buffer: on unless
 * `JS2WASM_NUMBER_TO_STRING_INTEGER_FASTPATH=0`. One reading for both pipelines, which must agree on the body.
 */
export function numberToStringIntegerBeforeScratch(): boolean {
  return process.env.JS2WASM_NUMBER_TO_STRING_INTEGER_FASTPATH !== "0";
}

export function buildNumberFormatToStringBody(resources: {
  readonly types: NumberFormatStringTypes;
  readonly finalize: FuncHandle;
  readonly radix: FuncHandle;
  readonly ryuToBuffer: FuncHandle;
  readonly integerBeforeScratch: boolean;
}): NativeNumberFormatBody {
  const strDataTypeIdx = resources.types.dataTypeIdx;
  const finalizeIdx = resources.finalize;
  const i32: ValType = { kind: "i32" };
  const f64: ValType = { kind: "f64" };
  const bufType: ValType = { kind: "ref", typeIdx: strDataTypeIdx };
  const radixIdx = resources.radix;
  const ryuToBufIdx = resources.ryuToBuffer;
  // params: 0 value:f64 ; locals: 1 buf 2 pos 3 neg 4 abs.
  const L_VALUE = 0;
  const L_BUF = 1;
  const L_POS = 2;
  const L_NEG = 3;
  const L_ABS = 4;

  // Integer formatting is the overwhelmingly common ToString path in loops
  // (array indices, counters, template substitutions).  The shared non-finite
  // prologue allocates a buffer for the text, but small integers
  // immediately delegate to the radix-10 formatter and never read that buffer.
  // Test the integer regime first so those calls avoid the dead allocation.
  // Keep an emission kill switch for exact A/B attribution and emergency
  // rollback; disabled output retains the former post-prologue guard.
  const integerBeforeScratch = resources.integerBeforeScratch;

  const smallIntegerReturn = (integerValue: NeutralInstr[], magnitude: NeutralInstr[]): NeutralInstr[] => [
    ...integerValue,
    ...integerValue,
    { op: "f64.floor" },
    { op: "f64.eq" },
    ...magnitude,
    { op: "f64.const", value: LARGEST_INT32 },
    { op: "f64.le" },
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: L_VALUE },
        { op: "f64.const", value: 10 },
        { op: "call", funcIdx: radixIdx },
        { op: "return" },
      ],
    },
  ];

  const preScratchIntegerReturn = (): NeutralInstr[] =>
    smallIntegerReturn([{ op: "local.get", index: L_VALUE }], [{ op: "local.get", index: L_VALUE }, { op: "f64.abs" }]);

  const postScratchIntegerReturn = (): NeutralInstr[] =>
    smallIntegerReturn([{ op: "local.get", index: L_ABS }], [{ op: "local.get", index: L_ABS }]);

  const finalizeReturn = (): NeutralInstr[] => [
    { op: "local.get", index: L_BUF },
    { op: "local.get", index: L_POS },
    { op: "call", funcIdx: finalizeIdx },
    { op: "return" },
  ];

  const body: NeutralInstr[] = [
    ...(integerBeforeScratch ? preScratchIntegerReturn() : []),
    ...emitNonFinitePrologue(finalizeIdx, strDataTypeIdx, L_VALUE, L_BUF, L_POS, L_NEG, L_ABS),

    // NOTE (#1537): the §6.1.6.1.20 exponential-notation regime is NOT special-
    // cased here. The shortest-roundtrip Ryū formatter below (`__num_ryu_to_buf`)
    // implements the full §6.1.6.1.20 framing and already chooses fixed vs
    // `d.dddde±N` by the decimal-point position `n` (exponential when n > 21 or
    // n <= -6), producing V8-exact output for `1e21`→"1e+21", `1e-7`→"1e-7",
    // `5e-324`, and Number.MAX_VALUE alike. The earlier #1836 magnitude-threshold
    // gate routed those through a fixed 15-significant-digit `emitExponential`,
    // which truncated the shortest representation (e.g. MAX_VALUE →
    // "1.79769313486232e+308"); Ryū supersedes it.

    // Small integers can reuse the radix-10 formatter exactly. With the fast
    // path enabled this branch already returned before scratch allocation; the
    // disabled form is deliberately the former byte-for-byte position/shape.
    ...(integerBeforeScratch ? [] : postScratchIntegerReturn()),

    // Fractional / unsafe-magnitude branch: shortest-roundtrip Ryū (#1537).
    // `__num_ryu_to_buf(abs, neg, buf, pos)` writes the §6.1.6.1.20-formatted
    // shortest decimal (including the leading '-' when neg) and returns the new
    // write position. Passing `abs` keeps the sign bit clear so the Ryū core
    // sees a positive value; the sign is reapplied by the formatter from `neg`.
    { op: "local.get", index: L_ABS },
    { op: "local.get", index: L_NEG },
    { op: "local.get", index: L_BUF },
    { op: "local.get", index: L_POS },
    { op: "call", funcIdx: ryuToBufIdx },
    { op: "local.set", index: L_POS },
    ...finalizeReturn(),
  ];

  return {
    locals: [
      { name: "buf", type: bufType },
      { name: "pos", type: i32 },
      { name: "neg", type: i32 },
      { name: "abs", type: f64 },
    ],
    body,
  };
}

/** `indexText` answers the text of a uint32 without the general formatter. */
export function buildNumberFormatNativeAdapterBody(resources: {
  readonly toString: FuncHandle;
  readonly indexText?: FuncHandle;
  readonly anyStringTypeIdx: number;
}): NativeNumberFormatBody {
  const general: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: resources.toString },
    { op: "value.to_object" },
    { op: "object.as", type: resources.anyStringTypeIdx },
  ];
  const { indexText } = resources;
  if (indexText === undefined) return { locals: [], body: general };
  // Saturation is used only to form a candidate. The round trip admits exactly
  // uint32 integers and -0, whose decimal representation is also "0".
  return {
    locals: [{ name: "index", type: { kind: "i32" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "local.get", index: 0 },
      { op: "i32.trunc_sat_f64_u" },
      { op: "local.tee", index: 1 },
      { op: "f64.convert_i32_u" },
      { op: "f64.eq" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "ref", typeIdx: resources.anyStringTypeIdx } },
        then: [
          { op: "local.get", index: 1 },
          { op: "call", funcIdx: indexText },
        ],
        else: general,
      },
    ],
  };
}
