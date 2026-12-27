// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { type IrPreparationControls } from "./program-middleend-ir.js";
import { readEnv } from "../../env.js";

/** Resolve legacy environment switches once, before entering typed preparation. */
export function resolveIrPreparationControlsFromEnv(): IrPreparationControls {
  const mode = readEnv("JS2WASM_IR_GVN");
  return Object.freeze({
    gvnMode: mode === "poison" ? "poison" : ["0", "off", "false"].includes(mode ?? "") ? "off" : "on",
    ownership: readEnv("JS2WASM_IR_OWNERSHIP") === "1" || readEnv("JS2WASM_IR_OWNERSHIP") === "true",
    escape: readEnv("JS2WASM_IR_ESCAPE") === "1" || readEnv("JS2WASM_IR_ESCAPE") === "true",
    verifyIntermediateAllocations: readEnv("IR_VERIFY_ALLOC") === "1" || readEnv("IR_VERIFY_ALLOC") === "true",
    verifyDominanceNaive: readEnv("JS2WASM_IR_VERIFY_DOMINANCE_NAIVE") === "1",
    ...(readEnv("JS2WASM_IR_CHECK_PROOFS") === "1" ? { checkProofs: true } : {}),
  });
}
