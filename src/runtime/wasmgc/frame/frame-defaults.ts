// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/**
 * The inert default a spill field is constructed with, by ValType (#2864 F1b).
 * Overwritten by the body's declaration on first entry into the owning state, so
 * it only has to satisfy `struct.new`'s field type.
 */
export function defaultSpillInstr(type: ValType): NeutralInstr {
  switch (type.kind) {
    case "f64":
      return { op: "f64.const", value: NaN };
    case "i32":
      return { op: "i32.const", value: 0 };
    case "i64":
      return { op: "i64.const", value: 0n };
    case "externref":
      return { op: "value.null" };
    default:
      return { op: "object.null", type: (type as { typeIdx: number }).typeIdx };
  }
}
