// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Operations } from "./operation.js";

export const GLOBAL_OPERATIONS: Operations<"global.get" | "global.set"> = {
  "global.get": { operands: {}, reads: { global: "target" }, backends: ["linear", "bytecode", "porffor"] },
  "global.set": {
    operands: { value: { fate: "opaque" } },
    result: "none",
    writes: { global: "target" },
    backends: ["linear", "bytecode", "porffor"],
  },
};

/** The variables of one function. A slot carries a value to its reads. */
export const SLOT_OPERATIONS: Operations<"slot.read" | "slot.write"> = {
  "slot.read": { operands: {}, slotRead: "slotIndex", backends: ["linear", "porffor"] },
  "slot.write": {
    operands: { value: { fate: "carried" } },
    result: "none",
    slotWritten: "slotIndex",
    backends: ["linear", "porffor"],
  },
};
