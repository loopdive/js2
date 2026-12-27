// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10170) `CompileOptions.optimizer: "llvm"`: a finished module for linear memory goes through the LLVM of the machine
// before Binaryen. Whoever asks for it gets it or an error, never a module without it.

import type { CompileOptions, CompileResult } from "../index.js";
import type { LlvmLevel } from "../native/webassembly/optimize-module.js";
import type { OptimizeOptions } from "../optimize.js";
import { buildLimits } from "../shared/contracts/build-preference.js";
import { requestedCompileTarget } from "../target-profile.js";
import { failResult } from "./output.js";

/** LLVM's -O3 gave larger programs that ran no faster than with -O2: the numbers are in the issue. */
function llvmLevel({ level, prefer }: Pick<OptimizeOptions, "level" | "prefer">): LlvmLevel {
  if (buildLimits(prefer).shrinks) return "-Oz";
  return level === 1 ? "-O1" : "-O2";
}

export const usesLlvm = (options: CompileOptions): boolean =>
  options.optimizer === "llvm" && requestedCompileTarget(options) === "linear";

export async function throughLlvm(
  result: CompileResult,
  requested: Pick<OptimizeOptions, "level" | "prefer">,
): Promise<CompileResult> {
  // Not in the bundle for browsers, which cannot run a clang.
  const { optimizeModule } = await import("../native/webassembly/optimize-module.js");
  try {
    const binary = optimizeModule(result.binary, llvmLevel(requested));
    return { ...result, binary };
  } catch (error) {
    const message = `LLVM did not optimize the module: ${(error as Error).message}`;
    return failResult([...result.errors, { message, line: 0, column: 0, severity: "error" }]);
  }
}
