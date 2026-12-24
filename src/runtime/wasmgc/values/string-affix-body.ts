// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { clampToLength, i32Const, localGet, localSet, localTee } from "./emit-idioms.js";
import { equal } from "./sequence-scans.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import { NATIVE_STR_FIELD_LEN, flatStringField, flatStringStart, type NativeStringLayout } from "./string-layouts.js";

/** Where the search string is anchored: at `position` (startsWith) or ending at it (endsWith). */
export type StringAffix = "start" | "end";

/**
 * (#8056) §22.1.3.24 / §22.1.3.7 steps 8–14: whether `search` occurs in `source` starting at, or ending at, `position`
 * clamped to `[0, len]`. A Boolean (i32).
 */
export function buildStringAffixDefinition(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx" | "anyStrTypeIdx">,
  flattenHandle: number,
  affix: StringAffix,
): NeutralFunction {
  const { nativeStrTypeIdx: flat, nativeStrDataTypeIdx: dataType } = layout;
  const data: ValType = { kind: "ref", typeIdx: dataType };
  const params = flatStringParams(
    flat,
    flattenHandle,
    ["source", "search"],
    {
      params: ["source", "search", "position"],
      locals: [
        { name: "length", type: { kind: "i32" } },
        { name: "searchLength", type: { kind: "i32" } },
        { name: "start", type: { kind: "i32" } },
        { name: "i", type: { kind: "i32" } },
        { name: "sourceData", type: data },
        { name: "searchData", type: data },
        { name: "sourceOff", type: { kind: "i32" } },
        { name: "searchOff", type: { kind: "i32" } },
      ],
    },
    layout.anyStrTypeIdx,
  );
  const [source, search] = params.sources;
  const { position, length, searchLength, start, i, sourceData, searchData, sourceOff, searchOff } = params.slots;
  const body: NeutralInstr[] = [
    ...flatStringField(source!, flat, NATIVE_STR_FIELD_LEN),
    localSet(length),
    ...flatStringField(search!, flat, NATIVE_STR_FIELD_LEN),
    localSet(searchLength),
    ...clampToLength(position, length),
    // The search must fit behind the start, or before the end.
    ...(affix === "start"
      ? ([localTee(start), localGet(searchLength), { op: "i32.add" }, localGet(length), { op: "i32.gt_s" }] as const)
      : ([localGet(searchLength), { op: "i32.sub" }, localTee(start), i32Const(0), { op: "i32.lt_s" }] as const)),
    { op: "if", blockType: { kind: "empty" }, then: [i32Const(0), { op: "return" }] },
    ...flatStringStart(source!, flat),
    localGet(start),
    { op: "i32.add" },
    ...flatStringStart(search!, flat),
    localGet(searchLength),
    equal(dataType, { a: sourceData, aStart: sourceOff, b: searchData, bStart: searchOff, count: searchLength, at: i }),
  ];
  return { locals: params.locals, body: [...params.preamble, ...castFlatReads(body, flat)] };
}
