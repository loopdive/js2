// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import type { NativeStringLayout } from "./string-layouts.js";

/** Reverse UTF-16 search over two native strings from an integer position (§22.1.3.11 StringLastIndexOf). */
export function buildStringLastIndexOfDefinition(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">,
  flattenHandle: number,
  carrierStringType?: number,
): NeutralFunction {
  const { nativeStrTypeIdx: strTypeIdx, nativeStrDataTypeIdx: strDataTypeIdx } = layout;
  const strDataRef: ValType = { kind: "ref", typeIdx: strDataTypeIdx };
  const params = flatStringParams(
    strTypeIdx,
    flattenHandle,
    ["haystack", "needle"],
    {
      params: ["haystack", "needle", "fromIndex"],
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
  const { fromIndex, hLen, nLen, i, j, hData, nData, hOff, nOff } = params.slots;
  const body: NeutralInstr[] = [
    { op: "local.get", index: haystack },
    { op: "record.get", type: strTypeIdx, field: 0 },
    { op: "local.set", index: hLen },
    { op: "local.get", index: needle },
    { op: "record.get", type: strTypeIdx, field: 0 },
    { op: "local.set", index: nLen },
    // (#2875) §22.1.3.9 step 8: start candidates are bounded by
    // min(max(pos, 0), …) — clamp fromIndex to ≥ 0 ONCE here so both the
    // empty-needle arm (min(fromIndex, hLen)) and the scan init
    // (min(fromIndex, hLen - nLen)) see the spec's max(pos, 0). Without it,
    // lastIndexOf('a', -1) started the reverse scan at -1 and returned -1
    // instead of checking position 0.
    // fromIndex = max(fromIndex, 0)
    { op: "local.get", index: fromIndex },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: fromIndex },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    { op: "select" },
    { op: "local.set", index: fromIndex },
    // if nLen == 0, return min(fromIndex, hLen)
    { op: "local.get", index: nLen },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: fromIndex },
        { op: "local.get", index: hLen },
        { op: "local.get", index: fromIndex },
        { op: "local.get", index: hLen },
        { op: "i32.lt_s" },
        { op: "select" },
        { op: "return" },
      ],
    },
    // hOff, nOff
    { op: "local.get", index: haystack },
    { op: "record.get", type: strTypeIdx, field: 1 },
    { op: "local.set", index: hOff },
    { op: "local.get", index: needle },
    { op: "record.get", type: strTypeIdx, field: 1 },
    { op: "local.set", index: nOff },
    // hData, nData
    { op: "local.get", index: haystack },
    { op: "record.get", type: strTypeIdx, field: 2 },
    { op: "local.set", index: hData },
    { op: "local.get", index: needle },
    { op: "record.get", type: strTypeIdx, field: 2 },
    { op: "local.set", index: nData },
    // i = min(fromIndex, hLen - nLen)
    { op: "local.get", index: fromIndex },
    { op: "local.get", index: hLen },
    { op: "local.get", index: nLen },
    { op: "i32.sub" },
    { op: "local.tee", index: i },
    { op: "local.get", index: fromIndex },
    { op: "local.get", index: i },
    { op: "i32.lt_s" },
    { op: "select" },
    { op: "local.set", index: i },
    // reverse scan
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: i },
            { op: "i32.const", value: 0 },
            { op: "i32.lt_s" },
            { op: "br_if", depth: 1 },
            { op: "i32.const", value: 0 },
            { op: "local.set", index: j },
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                {
                  op: "loop",
                  blockType: { kind: "empty" },
                  body: [
                    { op: "local.get", index: j },
                    { op: "local.get", index: nLen },
                    { op: "i32.ge_s" },
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: [{ op: "local.get", index: i }, { op: "return" }],
                    },
                    // hData[hOff + i + j]
                    { op: "local.get", index: hData },
                    { op: "local.get", index: hOff },
                    { op: "local.get", index: i },
                    { op: "i32.add" },
                    { op: "local.get", index: j },
                    { op: "i32.add" },
                    { op: "sequence.get_unsigned", type: strDataTypeIdx },
                    // nData[nOff + j]
                    { op: "local.get", index: nData },
                    { op: "local.get", index: nOff },
                    { op: "local.get", index: j },
                    { op: "i32.add" },
                    { op: "sequence.get_unsigned", type: strDataTypeIdx },
                    { op: "i32.ne" },
                    { op: "br_if", depth: 1 },
                    { op: "local.get", index: j },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: j },
                    { op: "br", depth: 0 },
                  ],
                },
              ],
            },
            { op: "local.get", index: i },
            { op: "i32.const", value: 1 },
            { op: "i32.sub" },
            { op: "local.set", index: i },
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
