// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { clampToLength, counterLoopInstrs, i32Const, localGet, localSet, localTee } from "./emit-idioms.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  flatStringField,
  type NativeStringLayout,
} from "./string-layouts.js";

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
  const field = (string: number, fieldIdx: number): NeutralInstr[] => flatStringField(string, flat, fieldIdx);
  const unit = (array: number, offset: number): NeutralInstr[] => [
    localGet(array),
    localGet(offset),
    localGet(i),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: dataType },
  ];
  const answer = (value: number): NeutralInstr[] => [i32Const(value), { op: "return" }];
  const body: NeutralInstr[] = [
    ...field(source!, NATIVE_STR_FIELD_LEN),
    localSet(length),
    ...field(search!, NATIVE_STR_FIELD_LEN),
    localSet(searchLength),
    ...clampToLength(position, length),
    ...(affix === "start" ? [] : [localGet(searchLength), { op: "i32.sub" } as const]),
    localTee(start),
    // The search must fit: start >= 0 and start + searchLength <= length.
    i32Const(0),
    { op: "i32.lt_s" },
    localGet(start),
    localGet(searchLength),
    { op: "i32.add" },
    localGet(length),
    { op: "i32.gt_s" },
    { op: "i32.or" },
    { op: "if", blockType: { kind: "empty" }, then: answer(0) },
    ...field(source!, NATIVE_STR_FIELD_DATA),
    localSet(sourceData),
    ...field(search!, NATIVE_STR_FIELD_DATA),
    localSet(searchData),
    ...field(source!, NATIVE_STR_FIELD_OFF),
    localGet(start),
    { op: "i32.add" },
    localSet(sourceOff),
    ...field(search!, NATIVE_STR_FIELD_OFF),
    localSet(searchOff),
    ...counterLoopInstrs({
      i,
      bound: [localGet(searchLength)],
      body: [
        ...unit(sourceData, sourceOff),
        ...unit(searchData, searchOff),
        { op: "i32.ne" },
        { op: "if", blockType: { kind: "empty" }, then: answer(0) },
      ],
    }),
    i32Const(1),
  ];
  return { locals: params.locals, body: [...params.preamble, ...castFlatReads(body, flat)] };
}
