// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import type { NativeStringLayout } from "./string-layouts.js";

/** Construct a native view after the caller has proved a valid ordered source range. */
export function buildFlatStringView(
  typeIdx: number,
  start: number,
  end: number,
  offset: number,
  backing: readonly Instr[],
): Instr[] {
  return [
    { op: "local.get", index: end },
    { op: "local.get", index: start },
    { op: "i32.sub" },
    { op: "local.get", index: offset },
    { op: "local.get", index: start },
    { op: "i32.add" },
    ...backing,
    { op: "struct.new", typeIdx },
  ];
}

/**
 * O(1) substring of a native string between two positions, each clamped to `[0, len]` and swapped when reversed (the
 * §22.1.3.25 tail every substring-like method reduces to): a view sharing the backing array.
 */
export function buildStringSubstringDefinition(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx">,
  flattenHandle: number,
  carrierStringType?: number,
): { locals: LocalDef[]; body: Instr[] } {
  const strTypeIdx = layout.nativeStrTypeIdx;
  const params = flatStringParams(
    strTypeIdx,
    flattenHandle,
    ["source"],
    {
      params: ["source", "start", "end"],
      locals: [
        { name: "sOff", type: { kind: "i32" } },
        { name: "sLen", type: { kind: "i32" } },
      ],
    },
    carrierStringType,
  );
  const s = params.sources[0]!;
  const { start, end, sOff, sLen } = params.slots;
  const body: Instr[] = [
    // sOff = s.off
    { op: "local.get", index: s },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 1 },
    { op: "local.set", index: sOff },

    // sLen = s.len
    { op: "local.get", index: s },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 0 },
    { op: "local.set", index: sLen },

    // Clamp start: max(0, min(start, sLen))
    { op: "local.get", index: start },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: start },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    { op: "select" },
    { op: "local.tee", index: start }, // start = max(0, start)
    { op: "local.get", index: sLen },
    { op: "local.get", index: start },
    { op: "local.get", index: sLen },
    { op: "i32.lt_s" },
    { op: "select" },
    { op: "local.set", index: start }, // start = min(start, sLen)

    // Clamp end: max(0, min(end, sLen))
    { op: "local.get", index: end },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: end },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    { op: "select" },
    { op: "local.tee", index: end }, // end = max(0, end)
    { op: "local.get", index: sLen },
    { op: "local.get", index: end },
    { op: "local.get", index: sLen },
    { op: "i32.lt_s" },
    { op: "select" },
    { op: "local.set", index: end }, // end = min(end, sLen)

    // Swap if start > end (JS substring semantics)
    { op: "local.get", index: start },
    { op: "local.get", index: end },
    { op: "i32.gt_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: end },
        { op: "local.get", index: start },
        { op: "local.set", index: end },
        { op: "local.set", index: start },
      ],
    },

    ...buildFlatStringView(strTypeIdx, start, end, sOff, [
      { op: "local.get", index: s },
      { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 2 },
    ]),
    // The carrier ABI answers an externref.
    ...(carrierStringType === undefined ? [] : [{ op: "extern.convert_any" } as const]),
  ];
  return {
    locals: params.locals,
    body: [...params.preamble, ...castFlatReads(body, strTypeIdx)],
  };
}
