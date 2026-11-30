// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { castFlatReads, flattenLocals } from "./string-equality-body.js";
import type { NativeStringLayout } from "./string-layouts.js";

type StringSearchLayout = Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;

/** UTF-16 search over two native strings and an integer starting position. */
export function buildStringIndexOfDefinition(
  layout: StringSearchLayout,
  flattenHandle: number,
  carrierStringType?: number,
): { locals: LocalDef[]; body: Instr[] } {
  const { nativeStrTypeIdx: strTypeIdx, nativeStrDataTypeIdx: strDataTypeIdx } = layout;
  const strDataRef: ValType = { kind: "ref", typeIdx: strDataTypeIdx };
  // The carrier ABI converts its externref inputs into typed scratch locals.
  const [haystack, needle] = carrierStringType === undefined ? [0, 1] : [13, 14];
  const LAST = 11;
  const N0 = 12;
  const body: Instr[] = [
    // hLen = haystack.len
    { op: "local.get", index: haystack },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 0 },
    { op: "local.set", index: 3 },
    // nLen = needle.len
    { op: "local.get", index: needle },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 0 },
    { op: "local.set", index: 4 },
    // if nLen == 0, return clamp(fromIndex, 0, hLen)
    { op: "local.get", index: 4 },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: 2 },
        { op: "i32.const", value: 0 },
        { op: "local.get", index: 2 },
        { op: "i32.const", value: 0 },
        { op: "i32.gt_s" },
        { op: "select" },
        { op: "local.tee", index: 5 },
        { op: "local.get", index: 3 },
        { op: "local.get", index: 5 },
        { op: "local.get", index: 3 },
        { op: "i32.lt_s" },
        { op: "select" },
        { op: "return" },
      ],
    },
    // hOff = haystack.off
    { op: "local.get", index: haystack },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 1 },
    { op: "local.set", index: 9 },
    // nOff = needle.off
    { op: "local.get", index: needle },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 1 },
    { op: "local.set", index: 10 },
    // hData = haystack.data
    { op: "local.get", index: haystack },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 2 },
    { op: "local.set", index: 7 },
    // nData = needle.data
    { op: "local.get", index: needle },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 2 },
    { op: "local.set", index: 8 },
    // (#3899) last = hLen - nLen — the highest candidate start. Hoisted out
    // of the outer loop; it used to be recomputed on every candidate.
    { op: "local.get", index: 3 },
    { op: "local.get", index: 4 },
    { op: "i32.sub" },
    { op: "local.set", index: LAST },
    // (#3899) n0 = needle[0] — safe, the nLen == 0 arm returned above.
    { op: "local.get", index: 8 },
    { op: "local.get", index: 10 },
    { op: "array.get_u", typeIdx: strDataTypeIdx },
    { op: "local.set", index: N0 },
    // i = max(fromIndex, 0)
    { op: "local.get", index: 2 },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: 2 },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    { op: "select" },
    { op: "local.set", index: 5 },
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
            { op: "local.get", index: 5 },
            { op: "local.get", index: LAST },
            { op: "i32.gt_s" },
            { op: "br_if", depth: 1 },
            // (#3899) First-code-unit skip: only set up the compare loop when
            // hData[hOff + i] == n0. On real text the overwhelming majority of
            // candidates fail here, and this arm is 1 load + 1 compare instead
            // of an inner-loop entry with two loads and a j induction variable.
            { op: "local.get", index: 7 },
            { op: "local.get", index: 9 },
            { op: "local.get", index: 5 },
            { op: "i32.add" },
            { op: "array.get_u", typeIdx: strDataTypeIdx },
            { op: "local.get", index: N0 },
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                // j = 1; inner loop compares the REMAINING needle units
                { op: "i32.const", value: 1 },
                { op: "local.set", index: 6 },
                {
                  op: "block",
                  blockType: { kind: "empty" },
                  body: [
                    {
                      op: "loop",
                      blockType: { kind: "empty" },
                      body: [
                        // if j >= nLen, match found — return i
                        { op: "local.get", index: 6 },
                        { op: "local.get", index: 4 },
                        { op: "i32.ge_s" },
                        {
                          op: "if",
                          blockType: { kind: "empty" },
                          then: [{ op: "local.get", index: 5 }, { op: "return" }],
                        },
                        // if hData[hOff + i + j] != nData[nOff + j], break inner
                        { op: "local.get", index: 7 },
                        { op: "local.get", index: 9 },
                        { op: "local.get", index: 5 },
                        { op: "i32.add" },
                        { op: "local.get", index: 6 },
                        { op: "i32.add" },
                        { op: "array.get_u", typeIdx: strDataTypeIdx },
                        { op: "local.get", index: 8 },
                        { op: "local.get", index: 10 },
                        { op: "local.get", index: 6 },
                        { op: "i32.add" },
                        { op: "array.get_u", typeIdx: strDataTypeIdx },
                        { op: "i32.ne" },
                        { op: "br_if", depth: 1 },
                        // j++
                        { op: "local.get", index: 6 },
                        { op: "i32.const", value: 1 },
                        { op: "i32.add" },
                        { op: "local.set", index: 6 },
                        { op: "br", depth: 0 },
                      ],
                    },
                  ],
                },
              ],
            },
            // i++
            { op: "local.get", index: 5 },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: 5 },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // not found
    { op: "i32.const", value: -1 },
  ];
  const sources = [haystack, needle];
  const preamble: Instr[] =
    carrierStringType === undefined
      ? []
      : sources.flatMap<Instr>((local, index) => [
          { op: "local.get", index },
          { op: "any.convert_extern" },
          { op: "ref.cast", typeIdx: carrierStringType },
          { op: "local.set", index: local },
        ]);
  return {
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
      ...(carrierStringType === undefined
        ? []
        : ["haystack", "needle"].map(
            (name): LocalDef => ({ name, type: { kind: "ref", typeIdx: carrierStringType } }),
          )),
    ],
    body: [...preamble, ...flattenLocals(strTypeIdx, flattenHandle, sources), ...castFlatReads(body, strTypeIdx)],
  };
}
