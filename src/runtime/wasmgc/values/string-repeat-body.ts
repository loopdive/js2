// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const, localGet, localSet, localTee, whileLoopInstrs } from "./emit-idioms.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  flatStringField,
  type NativeStringLayout,
} from "./string-layouts.js";

/**
 * (#8055) §22.1.3.18 steps 6–7: `count` copies of a native string, one flat string. The caller has validated `count`
 * (a non-negative integer) and the result length (within the native string limit), so the body only builds: one copy
 * of the source, then doubling copies of the already written prefix.
 */
export function buildStringRepeatDefinition(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx" | "anyStrTypeIdx">,
  flattenHandle: number,
): NeutralFunction {
  const { nativeStrTypeIdx: flat, nativeStrDataTypeIdx: dataType } = layout;
  const params = flatStringParams(
    flat,
    flattenHandle,
    ["source"],
    {
      params: ["source", "count"],
      locals: [
        { name: "total", type: { kind: "i32" } },
        { name: "filled", type: { kind: "i32" } },
        { name: "data", type: { kind: "ref", typeIdx: dataType } },
      ],
    },
    layout.anyStrTypeIdx,
  );
  const s = params.sources[0]!;
  const { count, total, filled, data } = params.slots;
  const field = (fieldIdx: number): NeutralInstr[] => flatStringField(s, flat, fieldIdx);
  /** min(a, b) of two i32 values pushed by `a` and `b`. */
  const min = (a: NeutralInstr[], b: NeutralInstr[]): NeutralInstr[] => [
    ...a,
    ...b,
    ...a,
    ...b,
    { op: "i32.lt_s" },
    { op: "select" },
  ];
  const copy: NeutralInstr = { op: "sequence.copy", to: dataType, from: dataType };
  const body: NeutralInstr[] = [
    ...field(NATIVE_STR_FIELD_LEN),
    localGet(count),
    { op: "i32.mul" },
    localTee(total),
    { op: "sequence.new_default", type: dataType },
    localSet(data),
    // The first copy: the source itself, none where the count is 0.
    localGet(data),
    i32Const(0),
    ...field(NATIVE_STR_FIELD_DATA),
    ...field(NATIVE_STR_FIELD_OFF),
    ...min(field(NATIVE_STR_FIELD_LEN), [localGet(total)]),
    localTee(filled),
    copy,
    // Then the written prefix doubles until it fills the result.
    ...whileLoopInstrs([
      localGet(filled),
      localGet(total),
      { op: "i32.ge_s" },
      { op: "br_if", depth: 1 },
      localGet(data),
      localGet(filled),
      localGet(data),
      i32Const(0),
      ...min([localGet(filled)], [localGet(total), localGet(filled), { op: "i32.sub" }]),
      copy,
      localGet(filled),
      localGet(filled),
      { op: "i32.add" },
      localSet(filled),
    ]),
    localGet(total),
    i32Const(0),
    localGet(data),
    { op: "record.new", type: flat },
    { op: "value.from_object" },
  ];
  return { locals: params.locals, body: [...params.preamble, ...castFlatReads(body, flat)] };
}
