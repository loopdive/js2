// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { NativeStringLayout } from "./string-layouts.js";

type CharCodeLayout = Pick<NativeStringLayout, "anyStrTypeIdx" | "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;

/** Read one UTF-16 unit after flattening, or return NaN for an out-of-range index. */
export function buildStringCharCodeAtDefinition(
  layout: CharCodeLayout,
  flatten: number,
  carrier = false,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { anyStrTypeIdx, nativeStrTypeIdx: strTypeIdx, nativeStrDataTypeIdx: strDataTypeIdx } = layout;
  const source = carrier ? 3 : 0;
  const body: NeutralInstr[] = [
    { op: "local.get", index: source },
    { op: "object.is", type: strTypeIdx },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "ref_null", typeIdx: strTypeIdx } },
      then: [
        { op: "local.get", index: source },
        { op: "object.as", type: strTypeIdx },
      ],
      else: [
        { op: "local.get", index: source },
        { op: "call", funcIdx: flatten },
      ],
    },
    { op: "local.set", index: 2 },
    { op: "local.get", index: 1 },
    { op: "i32.const", value: 0 },
    { op: "i32.lt_s" },
    { op: "local.get", index: 1 },
    { op: "local.get", index: 2 },
    { op: "record.get", type: strTypeIdx, field: 0 }, // .len
    { op: "i32.ge_s" },
    { op: "i32.or" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "f64" } },
      then: [{ op: "f64.const", value: Number.NaN }],
      else: [
        { op: "local.get", index: 2 },
        { op: "record.get", type: strTypeIdx, field: 2 }, // .data
        { op: "local.get", index: 2 },
        { op: "record.get", type: strTypeIdx, field: 1 }, // .off
        { op: "local.get", index: 1 },
        { op: "i32.add" },
        { op: "sequence.get_unsigned", type: strDataTypeIdx },
        { op: "f64.convert_i32_u" },
      ],
    },
  ];
  const locals: LocalDef[] = [{ name: "$flat", type: { kind: "ref_null", typeIdx: strTypeIdx } }];
  if (!carrier) return { locals, body };
  locals.push({ name: "$source", type: { kind: "ref", typeIdx: anyStrTypeIdx } });
  return {
    locals,
    body: [
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "object.as", type: anyStrTypeIdx },
      { op: "local.set", index: source },
      ...body,
    ],
  };
}
