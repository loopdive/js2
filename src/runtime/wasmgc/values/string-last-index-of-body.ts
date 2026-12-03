// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import type { NativeStringLayout } from "./string-layouts.js";

/** Reverse UTF-16 search over two native strings from an integer position (§22.1.3.11 StringLastIndexOf). */
export function buildStringLastIndexOfDefinition(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">,
  flattenHandle: number,
  carrierStringType?: number,
): { locals: LocalDef[]; body: Instr[] } {
  const { nativeStrTypeIdx: strTypeIdx, nativeStrDataTypeIdx: strDataTypeIdx } = layout;
  const strDataRef: ValType = { kind: "ref", typeIdx: strDataTypeIdx };
  const params = flatStringParams(
    strTypeIdx,
    flattenHandle,
    ["haystack", "needle"],
    {
      params: 3,
      locals: [
        { name: "hLen", type: { kind: "i32" } },
        { name: "nLen", type: { kind: "i32" } },
        { name: "i", type: { kind: "i32" } },
        { name: "j", type: { kind: "i32" } },
        { name: "hData", type: strDataRef },
        { name: "nData", type: strDataRef },
        { name: "hOff", type: { kind: "i32" } },
        { name: "nOff", type: { kind: "i32" } },
      ],
    },
    carrierStringType,
  );
  const [haystack, needle] = params.sources;
  // params: haystack(0), needle(1), fromIndex(2)
  // locals: hLen(3), nLen(4), i(5), j(6), hData(7), nData(8), hOff(9), nOff(10)
  const body: Instr[] = [
    { op: "local.get", index: haystack },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 0 },
    { op: "local.set", index: 3 },
    { op: "local.get", index: needle },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 0 },
    { op: "local.set", index: 4 },
    // (#2875) §22.1.3.9 step 8: start candidates are bounded by
    // min(max(pos, 0), …) — clamp fromIndex to ≥ 0 ONCE here so both the
    // empty-needle arm (min(fromIndex, hLen)) and the scan init
    // (min(fromIndex, hLen - nLen)) see the spec's max(pos, 0). Without it,
    // lastIndexOf('a', -1) started the reverse scan at -1 and returned -1
    // instead of checking position 0.
    // fromIndex = max(fromIndex, 0)
    { op: "local.get", index: 2 },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: 2 },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    { op: "select" },
    { op: "local.set", index: 2 },
    // if nLen == 0, return min(fromIndex, hLen)
    { op: "local.get", index: 4 },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: 2 },
        { op: "local.get", index: 3 },
        { op: "local.get", index: 2 },
        { op: "local.get", index: 3 },
        { op: "i32.lt_s" },
        { op: "select" },
        { op: "return" },
      ],
    },
    // hOff, nOff
    { op: "local.get", index: haystack },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 1 },
    { op: "local.set", index: 9 },
    { op: "local.get", index: needle },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 1 },
    { op: "local.set", index: 10 },
    // hData, nData
    { op: "local.get", index: haystack },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 2 },
    { op: "local.set", index: 7 },
    { op: "local.get", index: needle },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 2 },
    { op: "local.set", index: 8 },
    // i = min(fromIndex, hLen - nLen)
    { op: "local.get", index: 2 },
    { op: "local.get", index: 3 },
    { op: "local.get", index: 4 },
    { op: "i32.sub" },
    { op: "local.tee", index: 5 },
    { op: "local.get", index: 2 },
    { op: "local.get", index: 5 },
    { op: "i32.lt_s" },
    { op: "select" },
    { op: "local.set", index: 5 },
    // reverse scan
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: 5 },
            { op: "i32.const", value: 0 },
            { op: "i32.lt_s" },
            { op: "br_if", depth: 1 },
            { op: "i32.const", value: 0 },
            { op: "local.set", index: 6 },
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                {
                  op: "loop",
                  blockType: { kind: "empty" },
                  body: [
                    { op: "local.get", index: 6 },
                    { op: "local.get", index: 4 },
                    { op: "i32.ge_s" },
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: [{ op: "local.get", index: 5 }, { op: "return" }],
                    },
                    // hData[hOff + i + j]
                    { op: "local.get", index: 7 },
                    { op: "local.get", index: 9 },
                    { op: "local.get", index: 5 },
                    { op: "i32.add" },
                    { op: "local.get", index: 6 },
                    { op: "i32.add" },
                    { op: "array.get_u", typeIdx: strDataTypeIdx },
                    // nData[nOff + j]
                    { op: "local.get", index: 8 },
                    { op: "local.get", index: 10 },
                    { op: "local.get", index: 6 },
                    { op: "i32.add" },
                    { op: "array.get_u", typeIdx: strDataTypeIdx },
                    { op: "i32.ne" },
                    { op: "br_if", depth: 1 },
                    { op: "local.get", index: 6 },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: 6 },
                    { op: "br", depth: 0 },
                  ],
                },
              ],
            },
            { op: "local.get", index: 5 },
            { op: "i32.const", value: 1 },
            { op: "i32.sub" },
            { op: "local.set", index: 5 },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // not found
    { op: "i32.const", value: -1 },
  ];
  return {
    locals: params.locals,
    body: [...params.preamble, ...castFlatReads(body, strTypeIdx)],
  };
}
