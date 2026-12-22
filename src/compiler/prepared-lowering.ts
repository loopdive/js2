// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8446) A sealed Prepared program holds neutral operations. This is the one place that turns it into the form of its
// backend, which decides how objects are stored.
import { lowerToLinearMemory } from "../backend/linear/module-lowering.js";
import { finalizeInternalGcProgram } from "../backend/wasmgc/program/internal-gc-carriers.js";
import { bundleArtifactHash } from "../bundle-manifest.js";
import { emitBinary } from "../emit/binary.js";
import type { CompileOptions } from "../index.js";
import type { WasmModule } from "../ir/types.js";
import { neutralProgram } from "../wasm/physical/neutral-program.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import type { CompileTargetProfile } from "../target-profile.js";

export function lowerPreparedProgram(
  mod: WasmModule,
  { backend, target }: CompileTargetProfile,
  request: CompileOptions["propertyReadProfiling"],
): WasmModule {
  const program = neutralProgram(mod);
  const lower = backend === "linear" ? lowerToLinearMemory<typeof program> : gcProgram<typeof program>;
  // The passes are for a closed module; a WASI program calls its host.
  if (target === "wasi") return lower(program);
  const fingerprint = (baseline: typeof program) => bundleArtifactHash(emitBinary(lower(baseline)));
  return lower(finalizeInternalGcProgram(program, request && { request, fingerprint }));
}
