// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8446) A sealed Prepared program holds neutral operations. This is the one place that turns it into the form of its
// backend, which decides how objects are stored.
import type { StartModule } from "../backend/linear/evaluated-startup.js";
import { lowerToLinearMemory } from "../backend/linear/module-lowering.js";
import { toWasiCommand } from "../runtime/platform/wasi/command-module.js";
import { HOST_AREA } from "../runtime/platform/wasi/host-area.js";
import { finalizeInternalGcProgram } from "../backend/wasmgc/program/internal-gc-carriers.js";
import { type ColdRegionProfile, outlineColdRegions } from "../backend/wasmgc/program/outline-cold-regions.js";
import { orderProfiledFields } from "../backend/wasmgc/program/profiled-field-order.js";
import { bundleArtifactHash } from "../bundle-manifest.js";
import { emitBinary } from "../emit/binary.js";
import { createEmptyModule, type WasmModule } from "../ir/types.js";
import type { CompileTargetProfile } from "../target-profile.js";
import { emittedFunctionBodies } from "../wasm/code-immediates.js";
import { neutralProgram } from "../wasm/physical/neutral-program.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import { shareLocals } from "../wasm/physical/shared-locals.js";
import type { PreparedProfileOptions } from "./ir-program-presentation.js";

/** The hashes of the bodies a profile names, by function index. */
function profiledBodies(profile: ColdRegionProfile, raw: WasmModule): Map<number, string> {
  const names = new Set(profile.functions.map(({ name }) => name));
  const hashes = new Map<number, string>();
  let index = 0;
  for (const body of names.size ? emittedFunctionBodies(emitBinary(raw)) : []) {
    if (names.has(raw.functions[index]!.name)) hashes.set(index, bundleArtifactHash(body));
    index++;
  }
  return hashes;
}

export function lowerPreparedProgram(
  mod: WasmModule,
  { backend, environment }: CompileTargetProfile,
  options: PreparedProfileOptions,
  relocatableObject: boolean,
): WasmModule {
  const program = neutralProgram(mod);
  const command = environment === "wasi";
  // What a command does on starting is for its host to see, so it does not start now.
  const lower = (neutral: typeof program, start?: StartModule): WasmModule =>
    backend === "linear"
      ? lowerToLinearMemory(neutral, command ? { reserved: HOST_AREA.end } : { start })
      : gcProgram(neutral);
  // (#8757) Behind every pass: one may add locals, or ask whether a local is written once. The profiles name this form.
  const finish = (passed: typeof program, start?: StartModule): WasmModule => lower(shareLocals(passed), start);
  const { propertyReadProfiling: request, coldRegionProfile, fieldOrderProfile } = options;
  let passed = finalizeInternalGcProgram(
    program,
    request && { request, fingerprint: (baseline) => bundleArtifactHash(emitBinary(finish(baseline))) },
    options.experimentalCompactRecordParentCache !== false,
  );
  // A cold arm is named by its place among the emitted `if`s, which only the WasmGC form shares with the program.
  if (backend === "wasmgc" && coldRegionProfile?.schema === "wasmgc-cold-if-v1" && !passed.imports.length)
    passed = outlineColdRegions(passed, coldRegionProfile, profiledBodies(coldRegionProfile, finish(passed)));
  if (
    fieldOrderProfile &&
    !relocatableObject &&
    !passed.imports.length &&
    request?.mode !== "instrument" &&
    options.truthinessProfiling?.mode !== "map"
  )
    passed = orderProfiledFields(passed, fieldOrderProfile);
  return command ? toWasiCommand(finish(passed)) : finish(passed, startModule);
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
