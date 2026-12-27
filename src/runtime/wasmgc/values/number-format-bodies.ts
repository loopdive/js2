// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { NumberFormatStringTypes } from "./number-format-radix-bodies.js";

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
const BUF_CAP = 256;
const MAX_SAFE_INTEGER = 9007199254740991;
// '0'
const C_MINUS = 45; // '-'
// '+'
// '.'
// 'e'

function putConst(strDataTypeIdx: number, bufLocal: number, posLocal: number, code: number): NeutralInstr[] {
  return [
    { op: "local.get", index: bufLocal },
    { op: "local.get", index: posLocal },
    { op: "i32.const", value: code },
    { op: "sequence.set", type: strDataTypeIdx },
    { op: "local.get", index: posLocal },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: posLocal },
  ];
}

function emitNonFinitePrologue(
  finalizeIdx: number,
  strDataTypeIdx: number,
  valueLocal: number,
  bufLocal: number,
  posLocal: number,
  tmpLocal: number,
  negLocal: number,
  absLocal: number,
): NeutralInstr[] {
  const writeWord = (w: string): NeutralInstr[] => {
    const out: NeutralInstr[] = [];
    for (const ch of w) out.push(...putConst(strDataTypeIdx, bufLocal, posLocal, ch.charCodeAt(0)));
    out.push(
      { op: "local.get", index: bufLocal },
      { op: "local.get", index: posLocal },
      { op: "call", funcIdx: finalizeIdx },
      { op: "return" },
    );
    return out;
  };

  return [
    // buf = array.new_default(BUF_CAP); pos = 0
    { op: "i32.const", value: BUF_CAP },
    { op: "sequence.new_default", type: strDataTypeIdx },
    { op: "local.set", index: bufLocal },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: posLocal },

    // if (value != value)  → NaN
    { op: "local.get", index: valueLocal },
    { op: "local.get", index: valueLocal },
    { op: "f64.ne" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: writeWord("NaN"),
    },

    // neg = value < 0
    { op: "local.get", index: valueLocal },
    { op: "f64.const", value: 0 },
    { op: "f64.lt" },
    { op: "local.set", index: negLocal },
    // abs = |value|
    { op: "local.get", index: valueLocal },
    { op: "f64.abs" },
    { op: "local.set", index: absLocal },

    // if (abs == Infinity) → write sign + "Infinity"
    { op: "local.get", index: absLocal },
    { op: "f64.const", value: Infinity },
    { op: "f64.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        // if neg write '-'
        { op: "local.get", index: negLocal },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: putConst(strDataTypeIdx, bufLocal, posLocal, C_MINUS),
        },
        ...writeWord("Infinity"),
      ],
    },
  ];
}

export function buildNumberFormatFinalizeBody(types: NumberFormatStringTypes): NativeNumberFormatBody {
  const strTypeIdx = types.nativeStringTypeIdx;
  const strDataTypeIdx = types.dataTypeIdx;
  const i32: ValType = { kind: "i32" };
  const bufType: ValType = { kind: "ref", typeIdx: strDataTypeIdx };

  // params: 0 buf:i16[], 1 len:i32 ; locals: 2 out:i16[], 3 i:i32
  const L_BUF = 0;
  const L_LEN = 1;
  const L_OUT = 2;
  const L_I = 3;

  const body: NeutralInstr[] = [
    // out = array.new_default(len)
    { op: "local.get", index: L_LEN },
    { op: "sequence.new_default", type: strDataTypeIdx },
    { op: "local.set", index: L_OUT },
    // i = 0
    { op: "i32.const", value: 0 },
    { op: "local.set", index: L_I },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: L_I },
            { op: "local.get", index: L_LEN },
            { op: "i32.ge_s" },
            { op: "br_if", depth: 1 },
            // out[i] = buf[i]
            { op: "local.get", index: L_OUT },
            { op: "local.get", index: L_I },
            { op: "local.get", index: L_BUF },
            { op: "local.get", index: L_I },
            { op: "sequence.get_unsigned", type: strDataTypeIdx },
            { op: "sequence.set", type: strDataTypeIdx },
            // i++
            { op: "local.get", index: L_I },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: L_I },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // struct.new $NativeString(len, off=0, out)
    { op: "local.get", index: L_LEN },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: L_OUT },
    { op: "record.new", type: strTypeIdx },
    { op: "value.from_object" },
    { op: "return" },
  ];

  return {
    locals: [
      { name: "out", type: bufType },
      { name: "i", type: i32 },
    ],
    body,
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
  // params: 0 value:f64 ; locals: 1 buf 2 pos 3 tmp 4 neg 5 abs.
  // The Ryū path keeps its own scratch inside __num_ryu_to_buf, so this function
  // only needs the prologue locals.
  const L_VALUE = 0;
  const L_BUF = 1;
  const L_POS = 2;
  const L_TMP = 3;
  const L_NEG = 4;
  const L_ABS = 5;

  // Integer formatting is the overwhelmingly common ToString path in loops
  // (array indices, counters, template substitutions).  The shared non-finite
  // prologue allocates a 256-code-unit Ryū scratch buffer, but safe integers
  // immediately delegate to the radix-10 formatter and never read that buffer.
  // Test the integer regime first so those calls avoid the dead allocation.
  // Keep an emission kill switch for exact A/B attribution and emergency
  // rollback; disabled output retains the former post-prologue guard.
  const integerBeforeScratch = resources.integerBeforeScratch;

  const safeIntegerReturn = (integerValue: NeutralInstr[], magnitude: NeutralInstr[]): NeutralInstr[] => [
    ...integerValue,
    ...integerValue,
    { op: "f64.floor" },
    { op: "f64.eq" },
    ...magnitude,
    { op: "f64.const", value: MAX_SAFE_INTEGER },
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
    safeIntegerReturn([{ op: "local.get", index: L_VALUE }], [{ op: "local.get", index: L_VALUE }, { op: "f64.abs" }]);

  const postScratchIntegerReturn = (): NeutralInstr[] =>
    safeIntegerReturn([{ op: "local.get", index: L_ABS }], [{ op: "local.get", index: L_ABS }]);

  const finalizeReturn = (): NeutralInstr[] => [
    { op: "local.get", index: L_BUF },
    { op: "local.get", index: L_POS },
    { op: "call", funcIdx: finalizeIdx },
    { op: "return" },
  ];

  const body: NeutralInstr[] = [
    ...(integerBeforeScratch ? preScratchIntegerReturn() : []),
    ...emitNonFinitePrologue(finalizeIdx, strDataTypeIdx, L_VALUE, L_BUF, L_POS, L_TMP, L_NEG, L_ABS),

    // NOTE (#1537): the §6.1.6.1.20 exponential-notation regime is NOT special-
    // cased here. The shortest-roundtrip Ryū formatter below (`__num_ryu_to_buf`)
    // implements the full §6.1.6.1.13 framing and already chooses fixed vs
    // `d.dddde±N` by the decimal-point position `n` (exponential when n > 21 or
    // n <= -6), producing V8-exact output for `1e21`→"1e+21", `1e-7`→"1e-7",
    // `5e-324`, and Number.MAX_VALUE alike. The earlier #1836 magnitude-threshold
    // gate routed those through a fixed 15-significant-digit `emitExponential`,
    // which truncated the shortest representation (e.g. MAX_VALUE →
    // "1.79769313486232e+308"); Ryū supersedes it.

    // Safe integers can reuse the radix-10 formatter exactly. With the fast
    // path enabled this branch already returned before scratch allocation; the
    // disabled form is deliberately the former byte-for-byte position/shape.
    ...(integerBeforeScratch ? [] : postScratchIntegerReturn()),

    // Fractional / unsafe-magnitude branch: shortest-roundtrip Ryū (#1537).
    // `__num_ryu_to_buf(abs, neg, buf, pos)` writes the §6.1.6.1.13-formatted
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
      { name: "tmp", type: i32 },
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
