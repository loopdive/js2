// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The status rule shared by value-only [[Get]] and the Error family's kernel reads.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** The status of a miss at the realm's incomplete Object.prototype. */
export const ROOT_MISS = 2;

/**
 * Consume the status for a value-only result. Statuses 0–2 are absent, found, or a miss at the realm's
 * incomplete Object.prototype. An unknown carrier or any other status traps.
 */
export function checkKernelGetStatus(): NeutralInstr[] {
  return [
    { op: "i32.const", value: ROOT_MISS },
    { op: "i32.gt_u" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
  ];
}

/**
 * Call the kernel's [[Get]] over object, key and receiver and keep its value in the local `value`, and its status in
 * `status` where the caller tells a miss at the incomplete Object.prototype from an absent property.
 */
export function kernelGetInto(
  get: FuncHandle,
  operands: readonly NeutralInstr[],
  value: number,
  status?: number,
): NeutralInstr[] {
  return [
    ...operands,
    { op: "call", funcIdx: get },
    { op: "local.set", index: value },
    ...(status === undefined ? [] : [{ op: "local.tee", index: status } satisfies NeutralInstr]),
    ...checkKernelGetStatus(),
  ];
}
