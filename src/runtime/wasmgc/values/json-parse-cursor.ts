// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The cursor the functions of the JSON parser share. */
import type { StructTypeDef } from "../../../wasm/model/module-records.js";

export const JSON_CURSOR_FIELD = Object.freeze({ data: 0, position: 1, end: 2, start: 3, capture: 4 } as const);

/** Only instruction operands mention this private cursor. The recursive functions share it through anyref. */
export function createJsonParseCursorType(strDataTypeIdx: number): StructTypeDef {
  return {
    kind: "struct",
    name: "$JsonP",
    fields: [
      { name: "$data", type: { kind: "ref", typeIdx: strDataTypeIdx }, mutable: false },
      { name: "$pos", type: { kind: "i32" }, mutable: true },
      { name: "$end", type: { kind: "i32" }, mutable: false },
      { name: "$start", type: { kind: "i32" }, mutable: false },
      // Whether the parse keeps records for a reviver.
      { name: "$capture", type: { kind: "i32" }, mutable: false },
    ],
  };
}
