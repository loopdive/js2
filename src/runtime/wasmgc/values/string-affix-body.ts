// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import type { NativeStringLayout } from "./string-layouts.js";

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
): { locals: LocalDef[]; body: Instr[] } {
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
  const get = (index: number): Instr => ({ op: "local.get", index });
  const set = (index: number): Instr => ({ op: "local.set", index });
  const field = (string: number, fieldIdx: number): Instr[] => [
    get(string),
    { op: "struct.get", typeIdx: flat, fieldIdx },
  ];
  const unit = (array: number, offset: number): Instr[] => [
    get(array),
    get(offset),
    get(i),
    { op: "i32.add" },
    { op: "array.get_u", typeIdx: dataType },
  ];
  const answer = (value: number): Instr[] => [{ op: "i32.const", value }, { op: "return" }];
  const body: Instr[] = [
    ...field(source!, 0),
    set(length),
    ...field(search!, 0),
    set(searchLength),
    // position = min(max(position, 0), length)
    get(position),
    { op: "i32.const", value: 0 },
    get(position),
    { op: "i32.const", value: 0 },
    { op: "i32.gt_s" },
    { op: "select" },
    { op: "local.tee", index: position },
    get(length),
    get(position),
    get(length),
    { op: "i32.lt_s" },
    { op: "select" },
    ...(affix === "start" ? [] : [get(searchLength), { op: "i32.sub" } as const]),
    { op: "local.tee", index: start },
    // The search must fit: start >= 0 and start + searchLength <= length.
    { op: "i32.const", value: 0 },
    { op: "i32.lt_s" },
    get(start),
    get(searchLength),
    { op: "i32.add" },
    get(length),
    { op: "i32.gt_s" },
    { op: "i32.or" },
    { op: "if", blockType: { kind: "empty" }, then: answer(0) },
    ...field(source!, 2),
    set(sourceData),
    ...field(search!, 2),
    set(searchData),
    ...field(source!, 1),
    get(start),
    { op: "i32.add" },
    set(sourceOff),
    ...field(search!, 1),
    set(searchOff),
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            get(i),
            get(searchLength),
            { op: "i32.ge_s" },
            { op: "br_if", depth: 1 },
            ...unit(sourceData, sourceOff),
            ...unit(searchData, searchOff),
            { op: "i32.ne" },
            { op: "if", blockType: { kind: "empty" }, then: answer(0) },
            get(i),
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            set(i),
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    { op: "i32.const", value: 1 },
  ];
  return { locals: params.locals, body: [...params.preamble, ...castFlatReads(body, flat)] };
}
