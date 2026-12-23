// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8446) A sealed Prepared program holds neutral operations. This is the one place that turns it into the form of its
// backend, which decides how objects are stored.
import { lowerToLinearMemory } from "../backend/linear/module-lowering.js";
import { finalizeInternalGcProgram } from "../backend/wasmgc/program/internal-gc-carriers.js";
import { type ColdRegionProfile, outlineColdRegions } from "../backend/wasmgc/program/outline-cold-regions.js";
import { orderProfiledFields } from "../backend/wasmgc/program/profiled-field-order.js";
import { bundleArtifactHash } from "../bundle-manifest.js";
import { emitBinary } from "../emit/binary.js";
import type { WasmModule } from "../ir/types.js";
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
  { backend, target }: CompileTargetProfile,
  options: PreparedProfileOptions,
  relocatableObject: boolean,
): WasmModule {
  const program = neutralProgram(mod);
  const lower = backend === "linear" ? lowerToLinearMemory<typeof program> : gcProgram<typeof program>;
  // The passes are for a closed module; a WASI program calls its host.
  if (target === "wasi") return lower(program);
  // (#8757) Behind every pass: one may add locals, or ask whether a local is written once. The profiles name this form.
  const finish = (passed: typeof program): WasmModule => lower(shareLocals(passed));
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
  return finish(passed);
}
