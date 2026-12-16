// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The status rule shared by value-only [[Get]] and the Error family's kernel reads.
 */
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";

/**
 * Consume the status for a value-only result. Statuses 0–2 are absent, found, or a miss at the realm's
 * incomplete Object.prototype. An unknown carrier or any other status traps.
 */
export function checkKernelGetStatus(): Instr[] {
  return [
    { op: "i32.const", value: 2 },
    { op: "i32.gt_u" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
  ];
}

/** Call the kernel's [[Get]] over object, key and receiver and keep its value in a local. */
export function kernelGetInto(get: FuncHandle, operands: readonly Instr[], value: number): Instr[] {
  return [...operands, { op: "call", funcIdx: get }, { op: "local.set", index: value }, ...checkKernelGetStatus()];
}
