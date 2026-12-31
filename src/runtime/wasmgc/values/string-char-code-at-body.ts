// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { NativeStringLayout } from "./string-layouts.js";

/** A flat string holds its units together: `len` of them, from `off` on in `data`. */
type FlatStringLayout = Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;
const [LEN, OFF, DATA] = [0, 1, 2];

const [SOURCE, INDEX, FLAT] = [0, 1, 2];
const flatLocal = ({ nativeStrTypeIdx }: FlatStringLayout): LocalDef => ({
  name: "$flat",
  type: { kind: "ref_null", typeIdx: nativeStrTypeIdx },
});

/** The unit at a proven index of a flat string, or the first unit when no index is needed. */
export const unitInRange = (
  { nativeStrTypeIdx, nativeStrDataTypeIdx }: FlatStringLayout,
  flat = FLAT,
  index = true,
): NeutralInstr[] => [
  { op: "local.get", index: flat },
  { op: "record.get", type: nativeStrTypeIdx, field: DATA },
  { op: "local.get", index: flat },
  { op: "record.get", type: nativeStrTypeIdx, field: OFF },
  ...(index ? ([{ op: "local.get", index: INDEX }, { op: "i32.add" }] as const) : []),
  { op: "sequence.get_unsigned", type: nativeStrDataTypeIdx, inBounds: true },
];

/** `(string, index: i32) -> f64`: the UTF-16 unit there, NaN for an index out of range. */
export function buildStringCharCodeAtDefinition(layout: FlatStringLayout, flatten: number): NeutralFunction {
  const { nativeStrTypeIdx } = layout;
  return {
    locals: [flatLocal(layout)],
    body: [
      { op: "local.get", index: SOURCE },
      { op: "object.is", type: nativeStrTypeIdx },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "ref", typeIdx: nativeStrTypeIdx } },
        then: [
          { op: "local.get", index: SOURCE },
          { op: "object.as", type: nativeStrTypeIdx },
        ],
        else: [
          { op: "local.get", index: SOURCE },
          { op: "call", funcIdx: flatten },
        ],
      },
      { op: "local.set", index: FLAT },
      { op: "local.get", index: INDEX },
      { op: "local.get", index: FLAT },
      { op: "record.get", type: nativeStrTypeIdx, field: LEN },
      // A negative index is a large one here.
      { op: "i32.lt_u" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "f64" } },
        then: [...unitInRange(layout), { op: "f64.convert_i32_u" }],
        else: [{ op: "f64.const", value: Number.NaN }],
      },
    ],
  };
}

/** `(string) -> i32`: whether the string is flat. */
export const buildStringIsFlatDefinition = ({ nativeStrTypeIdx }: FlatStringLayout): NeutralFunction => ({
  locals: [],
  body: [
    { op: "local.get", index: SOURCE },
    { op: "object.is", type: nativeStrTypeIdx },
  ],
});

/** `(string, index: i32) -> i32`: the UTF-16 unit of a flat string at one of its indices. The caller has tested both. */
export const buildFlatStringUnitDefinition = (layout: FlatStringLayout): NeutralFunction => ({
  locals: [flatLocal(layout)],
  body: [
    { op: "local.get", index: SOURCE },
    { op: "object.as", type: layout.nativeStrTypeIdx, proven: true },
    { op: "local.set", index: FLAT },
    ...unitInRange(layout),
  ],
});
