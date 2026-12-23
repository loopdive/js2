// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { clampToLength, i32Const, localGet, localSet, localTee, whileLoopInstrs } from "./emit-idioms.js";
import { equal } from "./sequence-scans.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import { NATIVE_STR_FIELD_LEN, flatStringField, flatStringStart, type NativeStringLayout } from "./string-layouts.js";

/** Reverse UTF-16 search over two native strings from an integer position (§22.1.3.11 StringLastIndexOf). */
export function buildStringLastIndexOfDefinition(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">,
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
        { name: "nLen", type: { kind: "i32" } },
        { name: "last", type: { kind: "i32" } },
        { name: "hData", type: data },
        { name: "nData", type: data },
        { name: "hOff", type: { kind: "i32" } },
        { name: "nOff", type: { kind: "i32" } },
        { name: "first", type: { kind: "i32" } },
        { name: "start", type: { kind: "i32" } },
        { name: "at", type: { kind: "i32" } },
      ],
    },
    carrierStringType,
  );
  const [haystack, needle] = params.sources;
  const { fromIndex, nLen, last, hData, nData, hOff, nOff, first, start, at } = params.slots;
  const body: NeutralInstr[] = [
    ...flatStringField(haystack!, flat, NATIVE_STR_FIELD_LEN),
    ...flatStringField(needle!, flat, NATIVE_STR_FIELD_LEN),
    localTee(nLen),
    { op: "i32.sub" },
    localSet(last),
    // The last place to try. It is negative when the needle is the longer one.
    ...clampToLength(fromIndex, last),
    localSet(fromIndex),
    localGet(nLen),
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: [localGet(fromIndex), { op: "return" }] },
    ...flatStringStart(needle!, flat),
    localSet(nOff),
    localTee(nData),
    localGet(nOff),
    { op: "sequence.get_unsigned", type: dataType },
    localSet(first),
    ...flatStringStart(haystack!, flat),
    localTee(hOff),
    localGet(fromIndex),
    { op: "i32.add" },
    localSet(start),
    localSet(hData),
    ...whileLoopInstrs<NeutralInstr>([
      localGet(start),
      localGet(hOff),
      { op: "i32.lt_s" },
      { op: "br_if", depth: 1 },
      // Most places fail at the first character.
      localGet(hData),
      localGet(start),
      { op: "sequence.get_unsigned", type: dataType },
      localGet(first),
      { op: "i32.eq" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          localGet(hData),
          localGet(start),
          localGet(nData),
          localGet(nOff),
          localGet(nLen),
          equal(dataType, { a: hData, aStart: start, b: nData, bStart: nOff, count: nLen, at }),
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [localGet(start), localGet(hOff), { op: "i32.sub" }, { op: "return" }],
          },
        ],
      },
      localGet(start),
      i32Const(1),
      { op: "i32.sub" },
      localSet(start),
    ]),
    i32Const(-1),
  ];
  return {
    locals: params.locals,
    body: [...params.preamble, ...castFlatReads(body, flat)],
  };
}
