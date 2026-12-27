// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { IrFunction } from "../nodes.js";
import { FixedParts } from "../packed/fixed-parts.js";
import { cleanUp } from "../passes/clean-up.js";
import { gvnFromEnv, recordLegacyGvnCountersOnce } from "../passes/gvn.js";
import { createGvnCounters } from "../passes/gvn-core.js";
import type { PreparedIrProgramProducerInput } from "./program.js";
import {
  optimizePreparedIrProgramIr,
  type IrPreparationControls,
  type IrProgramOptimizationResult,
} from "./program-middleend-ir.js";
import { readEnv } from "../../env.js";

/** The clean-up of the ordinary pipeline, for the functions of one program. */
export function hygienePasses(registry?: AllocSiteRegistry): (fn: IrFunction) => IrFunction {
  const choices = { registry, reuseValues: gvnFromEnv, parts: new FixedParts() };
  return (fn) => cleanUp(fn, choices);
}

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

export function optimizePreparedIrProgram(
  input: PreparedIrProgramProducerInput,
  allocations: AllocSiteRegistry,
): IrProgramOptimizationResult {
  const controls = resolveIrPreparationControlsFromEnv();
  const counters = createGvnCounters();
  try {
    return optimizePreparedIrProgramIr(input, allocations, controls, counters);
  } finally {
    recordLegacyGvnCountersOnce(counters);
  }
}
