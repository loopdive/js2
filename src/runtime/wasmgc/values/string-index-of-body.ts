// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { clampToLength, localGet, localSet, localTee } from "./emit-idioms.js";
import { find, search } from "./sequence-scans.js";
import { flatStringParams } from "./string-flat-params.js";
import { NATIVE_STR_FIELD_LEN, flatStringField, flatStringStart, type NativeStringLayout } from "./string-layouts.js";

type StringSearchLayout = Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;

/** Search from zero for a known UTF-16 unit. The shared scan returns an index relative to the slice. */
export function buildStringIndexOfUnitDefinition(layout: StringSearchLayout, flatten: number): NeutralFunction {
  const { nativeStrTypeIdx: flat, nativeStrDataTypeIdx: data } = layout;
  const { preamble, locals, sources, slots } = flatStringParams(flat, flatten, ["text"], {
    params: ["text", "wanted"],
    locals: [
      { name: "a", type: { kind: "ref", typeIdx: data } },
      { name: "aStart", type: { kind: "i32" } },
      { name: "place", type: { kind: "i32" } },
      { name: "last", type: { kind: "i32" } },
    ],
  });
  return {
    locals,
    body: [
      ...preamble,
      ...flatStringStart(sources[0]!, flat),
      ...flatStringField(sources[0]!, flat, NATIVE_STR_FIELD_LEN),
      localGet(slots.wanted),
      find(data, slots),
    ],
  };
}

/** UTF-16 search over two native strings and an integer starting position. */
export function buildStringIndexOfDefinition(
  layout: StringSearchLayout,
  flattenHandle: number,
  carrierStringType?: number,
): NeutralFunction {
  const { nativeStrTypeIdx: flat, nativeStrDataTypeIdx: dataType } = layout;
  const data: ValType = { kind: "ref", typeIdx: dataType };
  const params = flatStringParams(
    flat,
    flattenHandle,
    ["haystack", "needle"],
    {
      params: ["haystack", "needle", "fromIndex"],
      locals: [
        { name: "hLen", type: { kind: "i32" } },
        { name: "nLen", type: { kind: "i32" } },
        { name: "last", type: { kind: "i32" } },
        { name: "hData", type: data },
        { name: "nData", type: data },
        { name: "hOff", type: { kind: "i32" } },
        { name: "nOff", type: { kind: "i32" } },
        { name: "first", type: { kind: "i32" } },
        { name: "at", type: { kind: "i32" } },
      ],
    },
    carrierStringType,
  );
  const [haystack, needle] = params.sources;
  const { fromIndex, hLen, nLen, last, hData, nData, hOff, nOff, first, at } = params.slots;
  const body: NeutralInstr[] = [
    ...flatStringField(haystack!, flat, NATIVE_STR_FIELD_LEN),
    localSet(hLen),
    ...clampToLength(fromIndex, hLen),
    localSet(fromIndex),
    ...flatStringField(needle!, flat, NATIVE_STR_FIELD_LEN),
    localTee(nLen),
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [localGet(fromIndex), { op: "return" }] },
    ...flatStringStart(haystack!, flat),
    ...flatStringStart(needle!, flat),
    localGet(nLen),
    localGet(fromIndex),
    localGet(hLen),
    localGet(nLen),
    { op: "i32.sub" },
    search(dataType, {
      a: hData,
      aStart: hOff,
      b: nData,
      bStart: nOff,
      length: nLen,
      place: fromIndex,
      last,
      first,
      at,
    }),
  ];
  return {
    locals: params.locals,
    body: [...params.preamble, ...body],
  };
}
