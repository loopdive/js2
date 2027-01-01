// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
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
 * Whether `number_toString` answers a small integer before it allocates its scratch buffer: on unless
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
  const { finalize, radix, ryuToBuffer, integerBeforeScratch } = resources;
  const strDataTypeIdx = resources.types.dataTypeIdx;
  const [value, buffer, position, negative, abs] = [0, 1, 2, 3, 4];

  const smallIntegerReturn = (integer: NeutralInstr[], magnitude: NeutralInstr[]): NeutralInstr[] => [
    ...integer,
    ...integer,
    { op: "f64.floor" },
    { op: "f64.eq" },
    ...magnitude,
    f64Const(LARGEST_INT32),
    { op: "f64.le" },
    { op: "i32.and" },
    ifEmpty([localGet(value), f64Const(10), { op: "call", funcIdx: radix }, { op: "return" }]),
  ];

  return {
    locals: [
      { name: "buf", type: { kind: "ref", typeIdx: strDataTypeIdx } },
      { name: "pos", type: { kind: "i32" } },
      { name: "neg", type: { kind: "i32" } },
      { name: "abs", type: { kind: "f64" } },
    ],
    body: [
      // Small integers (indices, counters) are the common case and do not need the buffer that the prologue allocates.
      ...(integerBeforeScratch ? smallIntegerReturn([localGet(value)], [localGet(value), { op: "f64.abs" }]) : []),
      ...emitNonFinitePrologue(finalize, strDataTypeIdx, value, buffer, position, negative, abs),
      ...(integerBeforeScratch ? [] : smallIntegerReturn([localGet(abs)], [localGet(abs)])),
      // (#1537) Every other number, with and without an exponent.
      localGet(abs),
      localGet(negative),
      localGet(buffer),
      localGet(position),
      { op: "call", funcIdx: ryuToBuffer },
      localSet(position),
      localGet(buffer),
      localGet(position),
      { op: "call", funcIdx: finalize },
      { op: "return" },
    ],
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
