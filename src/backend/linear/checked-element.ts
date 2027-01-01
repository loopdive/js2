// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";

// A tee can supply the first operand. A tee after sequence.length copies
// that length instead of loading the independent index required here.
function operand(op: NeutralInstr | undefined, index: number, first = false): boolean {
  return (op?.op === "local.get" || (first && op?.op === "local.tee")) && op.index === index;
}

/** Only an adjacent unsigned rejection proves index < length on fallthrough. */
export function checkedElement(body: readonly NeutralInstr[], at: number): boolean {
  if (body[at - 3]?.op !== "br_if") return false;
  const sequence = body[at - 2];
  const index = body[at - 1];
  if (sequence?.op !== "local.get" || index?.op !== "local.get") return false;
  const first = body[at - 7];
  switch (body[at - 4]?.op) {
    case "i32.ge_u":
      return (
        operand(first, index.index, true) &&
        operand(body[at - 6], sequence.index) &&
        body[at - 5]?.op === "sequence.length"
      );
    case "i32.le_u":
      return (
        operand(first, sequence.index, true) &&
        body[at - 6]?.op === "sequence.length" &&
        operand(body[at - 5], index.index)
      );
    default:
      return false;
  }
}
