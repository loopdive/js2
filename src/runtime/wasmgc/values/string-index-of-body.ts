// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import type { NativeStringLayout } from "./string-layouts.js";

type StringSearchLayout = Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;

/** UTF-16 search over two native strings and an integer starting position. */
export function buildStringIndexOfDefinition(
  layout: StringSearchLayout,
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
        { name: "last", type: { kind: "i32" } },
        { name: "n0", type: { kind: "i32" } },
      ],
    },
    carrierStringType,
  );
  const [haystack, needle] = params.sources;
  const { fromIndex, hLen, nLen, i, j, hData, nData, hOff, nOff, last, n0 } = params.slots;
  const body: NeutralInstr[] = [
    // hLen = haystack.len
    { op: "local.get", index: haystack },
    { op: "record.get", type: strTypeIdx, field: 0 },
    { op: "local.set", index: hLen },
    // nLen = needle.len
    { op: "local.get", index: needle },
    { op: "record.get", type: strTypeIdx, field: 0 },
    { op: "local.set", index: nLen },
    // if nLen == 0, return clamp(fromIndex, 0, hLen)
    { op: "local.get", index: nLen },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: fromIndex },
        { op: "i32.const", value: 0 },
        { op: "local.get", index: fromIndex },
        { op: "i32.const", value: 0 },
        { op: "i32.gt_s" },
        { op: "select" },
        { op: "local.tee", index: i },
        { op: "local.get", index: hLen },
        { op: "local.get", index: i },
        { op: "local.get", index: hLen },
        { op: "i32.lt_s" },
        { op: "select" },
        { op: "return" },
      ],
    },
    // hOff = haystack.off
    { op: "local.get", index: haystack },
    { op: "record.get", type: strTypeIdx, field: 1 },
    { op: "local.set", index: hOff },
    // nOff = needle.off
    { op: "local.get", index: needle },
    { op: "record.get", type: strTypeIdx, field: 1 },
    { op: "local.set", index: nOff },
    // hData = haystack.data
    { op: "local.get", index: haystack },
    { op: "record.get", type: strTypeIdx, field: 2 },
    { op: "local.set", index: hData },
    // nData = needle.data
    { op: "local.get", index: needle },
    { op: "record.get", type: strTypeIdx, field: 2 },
    { op: "local.set", index: nData },
    // (#3899) last = hLen - nLen — the highest candidate start. Hoisted out
    // of the outer loop; it used to be recomputed on every candidate.
    { op: "local.get", index: hLen },
    { op: "local.get", index: nLen },
    { op: "i32.sub" },
    { op: "local.set", index: last },
    // (#3899) n0 = needle[0] — safe, the nLen == 0 arm returned above.
    { op: "local.get", index: nData },
    { op: "local.get", index: nOff },
    { op: "sequence.get_unsigned", type: strDataTypeIdx },
    { op: "local.set", index: n0 },
    // i = max(fromIndex, 0)
    { op: "local.get", index: fromIndex },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: fromIndex },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    { op: "select" },
    { op: "local.set", index: i },
    // outer loop: scan i from fromIndex to last
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            // if i > last, break
            { op: "local.get", index: i },
            { op: "local.get", index: last },
            { op: "i32.gt_s" },
            { op: "br_if", depth: 1 },
            // (#3899) First-code-unit skip: only set up the compare loop when
            // hData[hOff + i] == n0. On real text the overwhelming majority of
            // candidates fail here, and this arm is 1 load + 1 compare instead
            // of an inner-loop entry with two loads and a j induction variable.
            { op: "local.get", index: hData },
            { op: "local.get", index: hOff },
            { op: "local.get", index: i },
            { op: "i32.add" },
            { op: "sequence.get_unsigned", type: strDataTypeIdx },
            { op: "local.get", index: n0 },
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                // j = 1; inner loop compares the REMAINING needle units
                { op: "i32.const", value: 1 },
                { op: "local.set", index: j },
                {
                  op: "block",
                  blockType: { kind: "empty" },
                  body: [
                    {
                      op: "loop",
                      blockType: { kind: "empty" },
                      body: [
                        // if j >= nLen, match found — return i
                        { op: "local.get", index: j },
                        { op: "local.get", index: nLen },
                        { op: "i32.ge_s" },
                        {
                          op: "if",
                          blockType: { kind: "empty" },
                          then: [{ op: "local.get", index: i }, { op: "return" }],
                        },
                        // if hData[hOff + i + j] != nData[nOff + j], break inner
                        { op: "local.get", index: hData },
                        { op: "local.get", index: hOff },
                        { op: "local.get", index: i },
                        { op: "i32.add" },
                        { op: "local.get", index: j },
                        { op: "i32.add" },
                        { op: "sequence.get_unsigned", type: strDataTypeIdx },
                        { op: "local.get", index: nData },
                        { op: "local.get", index: nOff },
                        { op: "local.get", index: j },
                        { op: "i32.add" },
                        { op: "sequence.get_unsigned", type: strDataTypeIdx },
                        { op: "i32.ne" },
                        { op: "br_if", depth: 1 },
                        // j++
                        { op: "local.get", index: j },
                        { op: "i32.const", value: 1 },
                        { op: "i32.add" },
                        { op: "local.set", index: j },
                        { op: "br", depth: 0 },
                      ],
                    },
                  ],
                },
              ],
            },
            // i++
            { op: "local.get", index: i },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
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
