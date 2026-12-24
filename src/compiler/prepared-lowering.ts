// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8446) A sealed Prepared program holds neutral operations. This is the one place that turns it into the form of its
// backend, which decides how objects are stored.
import type { StartModule } from "../backend/linear/evaluated-startup.js";
import { lowerToLinearMemory } from "../backend/linear/module-lowering.js";
import { finalizeInternalGcProgram } from "../backend/wasmgc/program/internal-gc-carriers.js";
import { bundleArtifactHash } from "../bundle-manifest.js";
import { emitBinary } from "../emit/binary.js";
import type { CompileOptions } from "../index.js";
import { createEmptyModule, type WasmModule } from "../ir/types.js";
import { neutralProgram } from "../wasm/physical/neutral-program.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import type { CompileTargetProfile } from "../target-profile.js";

export function lowerPreparedProgram(
  mod: WasmModule,
  { backend, target }: CompileTargetProfile,
  request: CompileOptions["propertyReadProfiling"],
): WasmModule {
  const program = neutralProgram(mod);
  const lower = (neutral: typeof program, start?: StartModule) =>
    backend === "linear" ? lowerToLinearMemory(neutral, start) : gcProgram(neutral);
  // The passes are for a closed module; a WASI program calls its host.
  if (target === "wasi") return lower(program);
  const fingerprint = (baseline: typeof program) => bundleArtifactHash(emitBinary(lower(baseline)));
  return lower(finalizeInternalGcProgram(program, request && { request, fingerprint }), startModule);
}

/** (#9024) A program that throws or traps does not start, and neither does any where the compiler has no WebAssembly. */
const startModule: StartModule = (module) => {
  if (typeof WebAssembly === "undefined") return undefined;
  const binary = emitBinary({ ...createEmptyModule(), ...module });
  try {
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
    return { exports, size: binary.length };
  } catch (error) {
    // Not the program's failure, but the compiler's.
    if (error instanceof WebAssembly.CompileError) throw error;
    return undefined;
  }
};
