// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import type { NativeStringLayout } from "./string-layouts.js";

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
      params: 3,
      locals: [
        { name: "sOff", type: { kind: "i32" } },
        { name: "sLen", type: { kind: "i32" } },
      ],
    },
    carrierStringType,
  );
  const s = params.sources[0]!;
  // params: s(0), start(1), end(2); locals: sOff(3), sLen(4)
  const body: Instr[] = [
    // sOff = s.off
    { op: "local.get", index: s },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 1 },
    { op: "local.set", index: 3 },

    // sLen = s.len
    { op: "local.get", index: s },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 0 },
    { op: "local.set", index: 4 },

    // Clamp start: max(0, min(start, sLen))
    { op: "local.get", index: 1 },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: 1 },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    { op: "select" },
    { op: "local.tee", index: 1 }, // start = max(0, start)
    { op: "local.get", index: 4 },
    { op: "local.get", index: 1 },
    { op: "local.get", index: 4 },
    { op: "i32.lt_s" },
    { op: "select" },
    { op: "local.set", index: 1 }, // start = min(start, sLen)

    // Clamp end: max(0, min(end, sLen))
    { op: "local.get", index: 2 },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: 2 },
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    { op: "select" },
    { op: "local.tee", index: 2 }, // end = max(0, end)
    { op: "local.get", index: 4 },
    { op: "local.get", index: 2 },
    { op: "local.get", index: 4 },
    { op: "i32.lt_s" },
    { op: "select" },
    { op: "local.set", index: 2 }, // end = min(end, sLen)

    // Swap if start > end (JS substring semantics)
    { op: "local.get", index: 1 },
    { op: "local.get", index: 2 },
    { op: "i32.gt_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: 2 },
        { op: "local.get", index: 1 },
        { op: "local.set", index: 2 },
        { op: "local.set", index: 1 },
      ],
    },

    // struct.new(len = end - start, off = sOff + start, s.data)
    { op: "local.get", index: 2 }, // end
    { op: "local.get", index: 1 }, // start
    { op: "i32.sub" }, // len = end - start
    { op: "local.get", index: 3 }, // sOff
    { op: "local.get", index: 1 }, // start
    { op: "i32.add" }, // off = sOff + start
    { op: "local.get", index: s }, // s
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 2 }, // s.data
    { op: "struct.new", typeIdx: strTypeIdx },
    // The carrier ABI answers an externref.
    ...(carrierStringType === undefined ? [] : [{ op: "extern.convert_any" } as const]),
  ];
  return {
    locals: params.locals,
    body: [...params.preamble, ...castFlatReads(body, strTypeIdx)],
  };
}
