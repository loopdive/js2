// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { flattenStringParam } from "./string-flatten-bodies.js";
import type { NativeStringLayout } from "./string-layouts.js";

type EscapeLayout = Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;

/**
 * (#3069, #8588) CreateHTML step 4.b (§B.2.2.2.1): a copy of the flat native string in local 1 with every `"` (U+0022)
 * code unit replaced by the six code units `&quot;`, left on the stack as a flat native string. Two passes: the first
 * counts the `"` units to size the output (`len + 5·nq`), the second fills it. The legacy `__str_html_escape_quot` and
 * the realm's `js.object.string-escape-quote` run these instructions over their own flattened parameter.
 */
export function buildHtmlQuoteEscape({
  nativeStrTypeIdx: strTypeIdx,
  nativeStrDataTypeIdx: strDataTypeIdx,
}: EscapeLayout): {
  readonly locals: LocalDef[];
  readonly escaped: NeutralInstr[];
} {
  const i32 = { kind: "i32" } as const;
  const flatStrRef = { kind: "ref", typeIdx: strTypeIdx } as const;
  const strDataRef = { kind: "ref", typeIdx: strDataTypeIdx } as const;
  // locals: flat(1), data(2), off(3), len(4), i(5), nq(6), outLen(7),
  //         outArr(8), j(9), cu(10)
  const FLAT = 1,
    DATA = 2,
    OFF = 3,
    LEN = 4,
    I = 5,
    NQ = 6,
    OUTLEN = 7,
    OUTARR = 8,
    J = 9,
    CU = 10;

  // '&quot;' code units.
  const QUOT: number[] = [0x26 /* & */, 0x71 /* q */, 0x75 /* u */, 0x6f /* o */, 0x74 /* t */, 0x3b /* ; */];

  // load data[off + i] (zero-extended i16 → i32)
  const loadUnit = (idxLocal: number): NeutralInstr[] => [
    { op: "local.get", index: DATA },
    { op: "local.get", index: OFF },
    { op: "local.get", index: idxLocal },
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: strDataTypeIdx },
  ];

  // Pass-2 store of one QUOT unit at outArr[J + k]. J is advanced by 6 after
  // the run.
  const storeQuotUnit = (k: number): NeutralInstr[] => [
    { op: "local.get", index: OUTARR },
    { op: "local.get", index: J },
    { op: "i32.const", value: k },
    { op: "i32.add" },
    { op: "i32.const", value: QUOT[k]! },
    { op: "sequence.set", type: strDataTypeIdx },
  ];

  const escaped: NeutralInstr[] = [
    // data = flat.data (field 2), off = flat.off (field 1), len = flat.len (field 0)
    { op: "local.get", index: FLAT },
    { op: "record.get", type: strTypeIdx, field: 2 },
    { op: "local.set", index: DATA },
    { op: "local.get", index: FLAT },
    { op: "record.get", type: strTypeIdx, field: 1 },
    { op: "local.set", index: OFF },
    { op: "local.get", index: FLAT },
    { op: "record.get", type: strTypeIdx, field: 0 },
    { op: "local.set", index: LEN },

    // --- pass 1: nq = count of '"' units ---
    { op: "i32.const", value: 0 },
    { op: "local.set", index: NQ },
    { op: "i32.const", value: 0 },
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
            { op: "local.get", index: LEN },
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            // if (data[off+i] == 0x22) nq++
            ...loadUnit(I),
            { op: "i32.const", value: 0x22 },
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: NQ },
                { op: "i32.const", value: 1 },
                { op: "i32.add" },
                { op: "local.set", index: NQ },
              ],
            },
            { op: "local.get", index: I },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: I },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },

    // outLen = len + nq*5 ; outArr = array.new_default(outLen)
    { op: "local.get", index: LEN },
    { op: "local.get", index: NQ },
    { op: "i32.const", value: 5 },
    { op: "i32.mul" },
    { op: "i32.add" },
    { op: "local.set", index: OUTLEN },
    { op: "local.get", index: OUTLEN },
    { op: "sequence.new_default", type: strDataTypeIdx },
    { op: "local.set", index: OUTARR },

    // --- pass 2: fill ---
    { op: "i32.const", value: 0 },
    { op: "local.set", index: I },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: J },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: I },
            { op: "local.get", index: LEN },
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            // cu = data[off+i]
            ...loadUnit(I),
            { op: "local.set", index: CU },
            { op: "local.get", index: CU },
            { op: "i32.const", value: 0x22 },
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                // write '&quot;' at outArr[J..J+5], J += 6
                ...storeQuotUnit(0),
                ...storeQuotUnit(1),
                ...storeQuotUnit(2),
                ...storeQuotUnit(3),
                ...storeQuotUnit(4),
                ...storeQuotUnit(5),
                { op: "local.get", index: J },
                { op: "i32.const", value: 6 },
                { op: "i32.add" },
                { op: "local.set", index: J },
              ],
              else: [
                // outArr[J] = cu ; J += 1
                { op: "local.get", index: OUTARR },
                { op: "local.get", index: J },
                { op: "local.get", index: CU },
                { op: "sequence.set", type: strDataTypeIdx },
                { op: "local.get", index: J },
                { op: "i32.const", value: 1 },
                { op: "i32.add" },
                { op: "local.set", index: J },
              ],
            },
            { op: "local.get", index: I },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: I },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },

    // return struct.new $NativeString(outLen, 0, outArr)
    { op: "local.get", index: OUTLEN },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: OUTARR },
    { op: "record.new", type: strTypeIdx },
  ];

  return {
    locals: [
      { name: "flat", type: flatStrRef },
      { name: "data", type: strDataRef },
      { name: "off", type: i32 },
      { name: "len", type: i32 },
      { name: "i", type: i32 },
      { name: "nq", type: i32 },
      { name: "outLen", type: i32 },
      { name: "outArr", type: strDataRef },
      { name: "j", type: i32 },
      { name: "cu", type: i32 },
    ],
    escaped,
  };
}

/** The realm callable `js.object.string-escape-quote`: {@link buildHtmlQuoteEscape} of its string parameter. */
export function buildStringEscapeQuoteDefinition(
  layout: EscapeLayout & Pick<NativeStringLayout, "anyStrTypeIdx">,
  flatten: FuncHandle,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { locals, escaped } = buildHtmlQuoteEscape(layout);
  return {
    locals,
    body: [
      ...flattenStringParam(layout.anyStrTypeIdx, flatten),
      { op: "local.set", index: 1 },
      ...escaped,
      { op: "value.from_object" },
    ],
  };
}
