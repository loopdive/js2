// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** Typed Boolean carrier extraction; this is not general JavaScript ToBoolean. */
export function buildUnboxBooleanBody(boxBoolStructIdx: number): NeutralInstr[] {
  return [
    { op: "local.get", index: 0 },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "i32.const", value: 0 }, { op: "return" }],
    },
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "local.tee", index: 1 },
    { op: "object.is", type: boxBoolStructIdx },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: 1 },
        { op: "object.as", type: boxBoolStructIdx },
        { op: "record.get", type: boxBoolStructIdx, field: 0 },
        { op: "return" },
      ],
    },
    // not a boxed bool → false (conservative under wasi)
    { op: "i32.const", value: 0 },
  ];
}

export function buildUnboxBooleanLocals(): LocalDef[] {
  return [{ name: "$any_temp", type: { kind: "anyref" } }];
}

export function buildTypeofBooleanBody(boxBoolStructIdx: number): NeutralInstr[] {
  return [
    { op: "local.get", index: 0 },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "i32.const", value: 0 }, { op: "return" }],
    },
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "object.is", type: boxBoolStructIdx },
  ];
}

export type BooleanBoxBodyBindings =
  | { readonly mode: "allocating"; readonly typeIndex: number }
  | { readonly mode: "interned"; readonly trueGlobalIndex: number; readonly falseGlobalIndex: number };

/** Exact legacy primitive boxing recipe; allocation policy is explicit. */
export function buildBoxBooleanBody(bindings: BooleanBoxBodyBindings): NeutralInstr[] {
  if (bindings.mode === "allocating")
    return [{ op: "local.get", index: 0 }, { op: "record.new", type: bindings.typeIndex }, { op: "value.from_object" }];
  return [
    { op: "local.get", index: 0 },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [{ op: "global.get", index: bindings.trueGlobalIndex }, { op: "value.from_object" }],
      else: [{ op: "global.get", index: bindings.falseGlobalIndex }, { op: "value.from_object" }],
    },
  ];
}

export function buildBooleanBoxInitializer(typeIndex: number, value: 0 | 1): NeutralInstr[] {
  return [
    { op: "i32.const", value },
    { op: "record.new", type: typeIndex },
  ];
}
