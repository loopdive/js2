// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { clampToLength, i32Const, ifEmpty, localGet, recordGet } from "./emit-idioms.js";
import { flatStringParams } from "./string-flat-params.js";
import { wrapNativeWtf16String } from "./string-literal-bodies.js";
import { NATIVE_STR_FIELD_DATA, type NativeStringLayout } from "./string-layouts.js";

/** Construct a native view after the caller has proved a valid ordered source range. */
export function buildFlatStringView(
  nativeStrTypeIdx: number,
  start: number,
  end: number,
  offset: number,
  backing: readonly NeutralInstr[],
  hashedStrTypeIdx = -1,
): NeutralInstr[] {
  return [
    { op: "local.get", index: end },
    { op: "local.get", index: start },
    { op: "i32.sub" },
    { op: "local.get", index: offset },
    { op: "local.get", index: start },
    { op: "i32.add" },
    ...backing,
    ...wrapNativeWtf16String({ nativeStrTypeIdx, hashedStrTypeIdx }, 0),
  ];
}

/**
 * O(1) substring of a native string between two positions, each clamped to `[0, len]` and swapped when reversed (the
 * §22.1.3.25 tail every substring-like method reduces to): a view sharing the backing array, or (#10779) for one
 * character the text that `characterText` gives. The carrier ABI takes and answers externrefs.
 */
export function buildStringSubstringDefinition(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx" | "anyStrTypeIdx">,
  flattenHandle: number,
  characterText?: number,
): NeutralFunction {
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
    layout.anyStrTypeIdx,
  );
  const s = params.sources[0]!;
  const { start, end, sOff, sLen } = params.slots;
  const data: NeutralInstr[] = [localGet(s), recordGet(strTypeIdx, NATIVE_STR_FIELD_DATA)];
  const character = (text: number): NeutralInstr[] => [
    localGet(end),
    localGet(start),
    { op: "i32.sub" },
    i32Const(1),
    { op: "i32.eq" },
    ifEmpty<NeutralInstr>([
      ...data,
      localGet(sOff),
      localGet(start),
      { op: "i32.add" },
      { op: "sequence.get_unsigned", type: layout.nativeStrDataTypeIdx },
      { op: "call", funcIdx: text },
      { op: "value.from_object" },
      { op: "return" },
    ]),
  ];
  const body: NeutralInstr[] = [
    // sOff = s.off
    { op: "local.get", index: s },
    { op: "record.get", type: strTypeIdx, field: 1 },
    { op: "local.set", index: sOff },

    // sLen = s.len
    { op: "local.get", index: s },
    { op: "record.get", type: strTypeIdx, field: 0 },
    { op: "local.set", index: sLen },

    ...clampToLength(start, sLen),
    { op: "local.set", index: start },
    ...clampToLength(end, sLen),
    { op: "local.set", index: end },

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

    ...(characterText === undefined ? [] : character(characterText)),
    ...buildFlatStringView(strTypeIdx, start, end, sOff, data),
    { op: "value.from_object" },
  ];
  return {
    locals: params.locals,
    body: [...params.preamble, ...body],
  };
}
